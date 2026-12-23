package com.blixtwallet.nfc

/** Read-only NFC Forum Type 4 tag. A new invoice always requires a fresh application selection. */
internal class InvoiceTag(private val message: ByteArray, private var expiresAt: Long) {
  private val ndef = length(message.size) + message
  // Advertise 240-byte reads. With the two status bytes, a 255-byte read
  // would split across controller packets on the Pixel 9.
  private val capabilities = hex("000F2000F000FF0406E104") + length(ndef.size) + hex("00FF")
  private var selected: ByteArray? = null
  private var active = false

  // A fresh LND lookup may extend the same offer during a multi-command read.
  fun renew(message: ByteArray, expiresAt: Long, now: Long): Boolean {
    if (now >= this.expiresAt || now >= expiresAt || !this.message.contentEquals(message)) return false
    this.expiresAt = expiresAt
    return true
  }

  fun reset() {
    active = false
    selected = null
  }

  fun respond(command: ByteArray, now: Long): ByteArray {
    if (now >= expiresAt) {
      reset()
      return NOT_FOUND
    }
    if (command.contentEquals(SELECT_APP) || command.contentEquals(SELECT_APP_LE)) {
      active = true
      selected = null
      return OK
    }
    if (!active) return NOT_FOUND
    return when {
      command.contentEquals(SELECT_CC) -> OK.also { selected = capabilities }
      command.contentEquals(SELECT_NDEF) -> OK.also { selected = ndef }
      command.size == 5 && command[0] == 0.toByte() && command[1] == 0xB0.toByte() -> {
        val file = selected ?: return NOT_FOUND
        val offset = (command[2].unsigned() shl 8) + command[3].unsigned()
        if (offset >= file.size) return WRONG_OFFSET
        val count = command[4].unsigned().let { if (it == 0) 256 else it }
        file.copyOfRange(offset, minOf(file.size, offset + count)) + OK
      }
      command.getOrNull(1) == 0xA4.toByte() -> NOT_FOUND.also { selected = null }
      else -> UNSUPPORTED
    }
  }

  companion object {
    const val AID = "D2760000850101"
    private val SELECT_APP = hex("00A4040007$AID")
    private val SELECT_APP_LE = SELECT_APP + 0.toByte()
    private val SELECT_CC = hex("00A4000C02E103")
    private val SELECT_NDEF = hex("00A4000C02E104")
    private val OK = hex("9000")
    val NOT_FOUND = hex("6A82")
    private val WRONG_OFFSET = hex("6B00")
    private val UNSUPPORTED = hex("6D00")

    private fun Byte.unsigned() = toInt() and 0xff
    private fun length(size: Int) = byteArrayOf((size shr 8).toByte(), size.toByte())
    private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
  }
}
