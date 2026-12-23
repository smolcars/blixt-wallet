package com.blixtwallet

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream

private const val THUMBNAIL_SIZE = 192
// Leave room for base64 expansion and the JSON envelope in a 65,535-byte Lightning message.
private const val MAX_THUMBNAIL_BYTES = 40 * 1024

internal data class ImageThumbnail(val mimeType: String, val bytes: ByteArray)

internal fun createThumbnail(resolver: ContentResolver, uri: Uri): ImageThumbnail {
  fun openImage() = requireNotNull(resolver.openInputStream(uri))

  val exif = openImage().use { ExifInterface(it) }
  // Decode only a downsampled center square, even for full-resolution camera photos.
  val square = openImage().use { stream ->
    @Suppress("DEPRECATION") // The single-argument overload requires API 31.
    val decoder = requireNotNull(BitmapRegionDecoder.newInstance(stream, false))
    try {
      val side = minOf(decoder.width, decoder.height)
      val left = (decoder.width - side) / 2
      val top = (decoder.height - side) / 2
      val region = Rect(left, top, left + side, top + side)
      val options = BitmapFactory.Options().apply {
        inSampleSize = Integer.highestOneBit(maxOf(1, side / THUMBNAIL_SIZE))
      }
      requireNotNull(decoder.decodeRegion(region, options))
    } finally {
      decoder.recycle()
    }
  }

  // Re-encoding the pixels preserves orientation without sharing the photo's EXIF data.
  val png = square.hasAlpha()
  val format = if (png) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG
  val size = minOf(THUMBNAIL_SIZE, square.width)
  val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
  Canvas(bitmap).apply {
    rotate(exif.rotationDegrees.toFloat(), size / 2f, size / 2f)
    if (exif.isFlipped) scale(-1f, 1f, size / 2f, size / 2f)
    drawBitmap(square, null, Rect(0, 0, size, size), Paint(Paint.FILTER_BITMAP_FLAG))
  }

  val output = ByteArrayOutputStream()
  check(bitmap.compress(format, 85, output))
  if (output.size() > MAX_THUMBNAIL_BYTES) {
    output.reset()
    val smaller = Bitmap.createScaledBitmap(bitmap, size / 2, size / 2, true)
    check(smaller.compress(format, 85, output))
  }
  check(output.size() <= MAX_THUMBNAIL_BYTES)
  return ImageThumbnail(if (png) "image/png" else "image/jpeg", output.toByteArray())
}
