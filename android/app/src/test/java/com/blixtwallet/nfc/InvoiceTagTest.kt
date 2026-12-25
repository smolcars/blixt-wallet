package com.blixtwallet.nfc

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InvoiceTagTest {
  private val message = ByteArray(513) { it.toByte() }
  private val tag = InvoiceTag(message, expiresAt = 100)
  private val select = "00A4040007D2760000850101"
  private val selectNdef = "00A4000C02E104"
  private val ok = hex("9000")

  @Test fun readsCapabilitiesAndTheWholeNdefInChunks() {
    assertArrayEquals(ok, send(select + "00"))
    assertArrayEquals(ok, send("00A4000C02E103"))
    assertArrayEquals(hex("000F2000F000FF0406E104020300FF9000"), send("00B000000F"))
    assertArrayEquals(ok, send(selectNdef))
    assertArrayEquals(hex("02019000"), send("00B0000002"))
    assertArrayEquals(message.copyOfRange(0, 255) + ok, send("00B00002FF"))
    assertArrayEquals(message.copyOfRange(255, 511) + ok, send("00B0010100"))
    assertArrayEquals(message.copyOfRange(511, 513) + ok, send("00B00201FF"))
    assertArrayEquals(hex("6B00"), send("00B0020301"))
  }

  @Test fun advertisedReadSizeKeepsEachResponseInOneControllerPacket() {
    send(select)
    send("00A4000C02E103")
    val cc = send("00B000000F")
    val maxRead = ((cc[3].toInt() and 255) shl 8) + (cc[4].toInt() and 255)
    assertTrue(maxRead in 1..251)
    send(selectNdef)
    val nlen = send("00B0000002")
    val size = ((nlen[0].toInt() and 255) shl 8) + (nlen[1].toInt() and 255)
    var received = byteArrayOf()
    while (received.size < size) {
      val offset = received.size + 2
      val count = minOf(maxRead, size - received.size)
      val command = byteArrayOf(0, 0xB0.toByte(), (offset shr 8).toByte(), offset.toByte(), count.toByte())
      val reply = tag.respond(command, 99)
      assertEquals(count + 2, reply.size)
      assertArrayEquals(ok, reply.takeLast(2).toByteArray())
      received += reply.copyOf(count)
    }
    assertArrayEquals(message, received)
  }

  @Test fun onlyAFreshCheckOfTheSameInvoiceCanExtendAnOngoingRead() {
    send(select)
    send(selectNdef)
    assertFalse(tag.renew(byteArrayOf(42), 200, 99))
    assertTrue(tag.renew(message.copyOf(), 150, 99))
    assertArrayEquals(hex("02019000"), send("00B0000002", now = 101))
    assertFalse(tag.renew(message, 200, 150))
    assertArrayEquals(hex("6A82"), send("00B0000002", now = 150))
  }

  @Test fun doesNotServeExpiredOrInterruptedReads() {
    assertArrayEquals(hex("6A82"), send(selectNdef))
    assertArrayEquals(ok, send(select))
    assertArrayEquals(ok, send(selectNdef))
    tag.reset()
    assertArrayEquals(hex("6A82"), send("00B0000002"))
    send(select)
    send(selectNdef)
    assertArrayEquals(hex("6A82"), send("00B0000002", now = 100))
    assertArrayEquals(hex("6A82"), send(select, now = 101))
  }

  @Test fun rejectsWritesMalformedCommandsAndUnknownFiles() {
    send(select)
    assertArrayEquals(hex("6A82"), send("00B0000002"))
    send(selectNdef)
    assertArrayEquals(hex("6D00"), send("00D60000020000"))
    assertArrayEquals(hex("6D00"), send("00B0"))
    assertArrayEquals(hex("6D00"), send(""))
    assertArrayEquals(hex("6A82"), send("00A4000C02E105"))
    assertArrayEquals(hex("6A82"), send("00B0000002"))
  }

  @Test fun decodesTextUsingTheStatusByteAndSkipsMalformedRecords() {
    assertEquals("lnbc", decodeTextRecord(hex("05656E2D55536C6E6263")))
    assertEquals("lnbc", decodeTextRecord(hex("82656EFEFF006C006E00620063")))
    assertNull(decodeTextRecord(byteArrayOf()))
    assertNull(decodeTextRecord(hex("3F656E")))
    assertNull(decodeTextRecord(hex("02656E")))
  }

  private fun send(command: String, now: Long = 99) = tag.respond(hex(command), now)
  private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
}
