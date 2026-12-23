package com.blixtwallet.nfc

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.camera2.CameraManager
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.cardemulation.CardEmulation
import android.nfc.tech.Ndef
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.blixtwallet.NativeBlixtNfcSpec
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState

class BlixtNfcModule(context: ReactApplicationContext) :
  NativeBlixtNfcSpec(context), LifecycleEventListener {
  private val main = Handler(Looper.getMainLooper())
  private var reader: Promise? = null
  private var pendingRelease: Runnable? = null
  private var cleanup: (() -> Unit)? = null
  private val expire = Runnable { endSession() }
  private val adapterChanges = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == NfcAdapter.ACTION_ADAPTER_STATE_CHANGED) {
        // Recheck the adapter itself. Focus can return before NFC finishes starting.
        reactApplicationContext.emitDeviceEvent("blixtNfcAdapterChanged")
      }
    }
  }

  override fun getName() = NAME

  override fun initialize() {
    super.initialize()
    reactApplicationContext.addLifecycleEventListener(this)
    ContextCompat.registerReceiver(
      reactApplicationContext, adapterChanges, IntentFilter(NfcAdapter.ACTION_ADAPTER_STATE_CHANGED),
      ContextCompat.RECEIVER_EXPORTED
    )
  }

  override fun invalidate() {
    reactApplicationContext.unregisterReceiver(adapterChanges)
    reactApplicationContext.removeLifecycleEventListener(this)
    main.post { endSession() }
    super.invalidate()
  }

  override fun onHostPause() = endSession()
  override fun onHostDestroy() = endSession()
  override fun onHostResume() {}

  private fun foregroundActivity() = reactApplicationContext.currentActivity?.takeIf {
    reactApplicationContext.lifecycleState == LifecycleState.RESUMED && it.hasWindowFocus()
  }

  override fun isAvailable(promise: Promise) {
    promise.resolve(runCatching { NfcAdapter.getDefaultAdapter(reactApplicationContext)?.isEnabled == true }
      .getOrDefault(false))
  }

  override fun readTag(prompt: String, promise: Promise) {
    main.post {
      endSession()
      val activity = foregroundActivity()
      val adapter = activity?.let { runCatching { NfcAdapter.getDefaultAdapter(it) }.getOrNull() }
      if (activity == null || adapter == null) {
        promise.resolve(null)
        return@post
      }

      reader = promise
      val release = Runnable { endSession() }
      var detection = 0
      val callback = NfcAdapter.ReaderCallback { tag ->
        val records = runCatching {
          Ndef.get(tag)?.cachedNdefMessage?.records?.mapNotNull { it.value() }
        }.getOrNull().orEmpty()
        main.post onTag@{
          if (reader !== promise && pendingRelease !== release) return@onTag
          if (foregroundActivity() !== activity) return@onTag

          // Keep reader mode until the phones separate. Releasing it while they
          // still touch can send the same invoice to the system intent chooser.
          pendingRelease = release
          main.removeCallbacks(release)
          val current = ++detection
          val removed = NfcAdapter.OnTagRemovedListener {
            // A new emulated UID can trigger removal just before rediscovery.
            if (pendingRelease === release && current == detection) {
              main.removeCallbacks(release)
              main.postDelayed(release, REDISCOVERY_GRACE_MS)
            }
          }
          val ignored = runCatching { adapter.ignore(tag, TAG_DEBOUNCE_MS, removed, main) }
            .getOrDefault(false)
          // Bound the wait if the system loses the callback or the tag already left.
          main.postDelayed(release, if (ignored) REMOVAL_TIMEOUT_MS else TAG_DEBOUNCE_MS.toLong())
          if (reader === promise) {
            reader = null
            promise.resolve(Arguments.fromList(records))
          }
        }
      }
      fun startReader() {
        if (reader !== promise || foregroundActivity() !== activity) return
        try {
          adapter.enableReaderMode(activity, callback, READER_FLAGS, null)
        } catch (_: Exception) {
          endSession()
        }
      }

      // Some phones (e.g. Galaxy S22) silently drop reader mode while the
      // camera is open. The hardware can close well after the QR view unmounts.
      val cameras = activity.getSystemService(CameraManager::class.java)
      val resumeReader = Runnable { startReader() }
      val availability = object : CameraManager.AvailabilityCallback() {
        private val inUse = mutableSetOf<String>()
        override fun onCameraUnavailable(cameraId: String) { inUse.add(cameraId) }
        override fun onCameraAvailable(cameraId: String) {
          if (!inUse.remove(cameraId) || reader !== promise) return
          // The system camera service releases its NFC block asynchronously,
          // sometimes just after this callback. An immediate request can be lost.
          main.removeCallbacks(resumeReader)
          main.postDelayed(resumeReader, CAMERA_RELEASE_DELAY_MS)
        }
      }
      cleanup = {
        main.removeCallbacks(resumeReader)
        runCatching { cameras?.unregisterAvailabilityCallback(availability) }
        runCatching { adapter.disableReaderMode(activity) }
      }
      runCatching { cameras?.registerAvailabilityCallback(availability, main) }
      startReader()
    }
  }

  override fun offerInvoice(invoice: String, expiresAtMs: Double, promise: Promise) {
    main.post {
      val activity = foregroundActivity()
      val offered = activity != null && runCatching {
        offer(activity, invoice, expiresAtMs.toLong())
      }.getOrDefault(false)
      if (offered) {
        main.removeCallbacks(expire)
        main.postDelayed(expire, expiresAtMs.toLong() - System.currentTimeMillis())
      } else {
        endSession()
      }
      promise.resolve(offered)
    }
  }

  private fun offer(activity: Activity, invoice: String, expiresAt: Long): Boolean {
    if (invoice.isBlank() || expiresAt <= System.currentTimeMillis() ||
      !activity.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)
    ) return false
    val adapter = NfcAdapter.getDefaultAdapter(activity)?.takeIf { it.isEnabled } ?: return false
    val message = NdefMessage(NdefRecord.createUri("lightning:$invoice")).toByteArray()
    if (message.size > 0xfffc) return false
    if (InvoiceTagService.tag?.renew(message, expiresAt, System.currentTimeMillis()) == true) return true

    endSession()
    val cards = CardEmulation.getInstance(adapter)
    val service = ComponentName(activity, InvoiceTagService::class.java)

    // Unwind partial registration too, even if Android's NFC service restarts mid-operation.
    cleanup = {
      runCatching { cards.unsetPreferredService(activity) }
      runCatching { cards.removeAidsForService(service, CardEmulation.CATEGORY_OTHER) }
      if (Build.VERSION.SDK_INT >= 35) runCatching { adapter.resetDiscoveryTechnology(activity) }
    }
    if (!cards.registerAidsForService(service, CardEmulation.CATEGORY_OTHER, listOf(InvoiceTag.AID)) ||
      !cards.setPreferredService(activity, service)
    ) return false
    if (Build.VERSION.SDK_INT >= 35) {
      // Only the payer should poll, otherwise the two phones can read each other.
      adapter.setDiscoveryTechnology(activity, NfcAdapter.FLAG_READER_DISABLE, NfcAdapter.FLAG_LISTEN_KEEP)
    }
    InvoiceTagService.tag = InvoiceTag(message, expiresAt)
    return true
  }

  override fun stop() {
    // Send unmounts as soon as the read resolves. Let the tap finish first.
    main.post { if (pendingRelease == null) endSession() }
  }

  private fun endSession() {
    InvoiceTagService.tag = null
    main.removeCallbacks(expire)
    pendingRelease?.let { main.removeCallbacks(it) }
    pendingRelease = null
    cleanup?.invoke()
    cleanup = null
    reader?.resolve(null)
    reader = null
  }

  companion object {
    const val NAME = "BlixtNfc"
    private const val TAG_DEBOUNCE_MS = 1500
    private const val REDISCOVERY_GRACE_MS = 300L
    private const val REMOVAL_TIMEOUT_MS = 30_000L
    private const val CAMERA_RELEASE_DELAY_MS = 40L
    private const val READER_FLAGS = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
      NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V

    // Dynamic AID registrations survive process death. No invoice data is persisted.
    fun unregisterInvoice(context: Context) {
      if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION)) return
      runCatching {
        val adapter = NfcAdapter.getDefaultAdapter(context) ?: return
        CardEmulation.getInstance(adapter).removeAidsForService(
          ComponentName(context, InvoiceTagService::class.java), CardEmulation.CATEGORY_OTHER
        )
      }
    }
  }
}
