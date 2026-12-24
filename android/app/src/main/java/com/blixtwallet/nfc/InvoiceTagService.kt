package com.blixtwallet.nfc

import android.nfc.cardemulation.HostApduService
import android.os.Bundle

class InvoiceTagService : HostApduService() {
  override fun processCommandApdu(command: ByteArray, extras: Bundle?): ByteArray =
    tag?.respond(command, System.currentTimeMillis()) ?: InvoiceTag.NOT_FOUND

  override fun onDeactivated(reason: Int) {
    tag?.reset()
  }

  companion object {
    // Android delivers APDUs on the main thread, where the activity also sets and clears the tag.
    internal var tag: InvoiceTag? = null
  }
}
