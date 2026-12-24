package com.blixtwallet.nfc

import android.nfc.NdefRecord

internal fun NdefRecord.value(): String? = when {
  tnf == NdefRecord.TNF_WELL_KNOWN && type.contentEquals(NdefRecord.RTD_TEXT) ->
    decodeTextRecord(payload)
  tnf == NdefRecord.TNF_WELL_KNOWN && type.contentEquals(NdefRecord.RTD_URI) ->
    toUri()?.toString()
  tnf == NdefRecord.TNF_MIME_MEDIA && toMimeType() == "text/plain" ->
    String(payload, Charsets.UTF_8)
  else -> null
}

internal fun decodeTextRecord(payload: ByteArray): String? {
  val status = payload.firstOrNull()?.toInt() ?: return null
  val start = 1 + (status and 0x3f) // Status byte and language code
  if (start >= payload.size) return null
  val charset = if (status and 0x80 == 0) Charsets.UTF_8 else Charsets.UTF_16
  return String(payload, start, payload.size - start, charset)
}
