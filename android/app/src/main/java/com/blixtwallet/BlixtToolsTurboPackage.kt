package com.blixtwallet

import com.blixtwallet.nfc.BlixtNfcModule
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class BlixtToolsTurboPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    when (name) {
      BlixtToolsTurboModule.NAME -> BlixtToolsTurboModule(reactContext)
      BlixtNfcModule.NAME -> BlixtNfcModule(reactContext)
      else -> null
    }

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      BlixtNfcModule.NAME to ReactModuleInfo(
        BlixtNfcModule.NAME, BlixtNfcModule.NAME, false, false, false, true
      ),
      BlixtToolsTurboModule.NAME to ReactModuleInfo(
        BlixtToolsTurboModule.NAME,
        BlixtToolsTurboModule.NAME,
        false, // canOverrideExistingModule
        false, // needsEagerInit
        false, // isCxxModule
        true // isTurboModule
      )
    )
  }
}
