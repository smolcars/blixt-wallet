package com.blixtwallet

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.util.Log
import com.blixtwallet.nfc.BlixtNfcModule
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost


import com.hypertrack.hyperlog.HyperLog

class MainApplication : Application(), ReactApplication {

override val reactHost: ReactHost by lazy {
        getDefaultReactHost(
          context = applicationContext,
          packageList =
            PackageList(this).packages.apply {
              // Packages that cannot be autolinked yet can be added manually here, for example:
              // add(MyReactNativePackage())

              // TurboModules
              add(LndMobileToolsTurboPackage())
              add(BlixtToolsTurboPackage())
              add(ScheduledSyncTurboPackage())
            },
        )
      }

    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(ProcessStateCallbacks)
        BlixtNfcModule.unregisterInvoice(this)
        loadReactNative(this)

        /**
         * Blixt:
         */
        HyperLog.initialize(this)
        HyperLog.setLogLevel(
            if (BuildConfig.DEBUG) Log.VERBOSE else Log.DEBUG
        )
    }

    private object ProcessStateCallbacks : ActivityLifecycleCallbacks {
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) =
            AppProcessState.onActivityCreated()

        override fun onActivityStarted(activity: Activity) =
            AppProcessState.onActivityStarted()

        override fun onActivityStopped(activity: Activity) =
            AppProcessState.onActivityStopped()

        override fun onActivityResumed(activity: Activity) = Unit
        override fun onActivityPaused(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
        override fun onActivityDestroyed(activity: Activity) = Unit
    }
}
