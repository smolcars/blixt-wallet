import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  // BlixtTools presents share sheets through the app delegate's window.
  weak var window: UIWindow?

  private let reactNativeDelegate = ReactNativeDelegate()
  var hasStartedReactNative = false
  lazy var reactNativeFactory: RCTReactNativeFactory = {
    reactNativeDelegate.dependencyProvider = RCTAppDependencyProvider()
    return RCTReactNativeFactory(delegate: reactNativeDelegate)
  }()

  @MainActor static func currentLaunchMode() -> String {
    if UIApplication.shared.applicationState != .background {
      return "foreground"
    }
    let started = (UIApplication.shared.delegate as? AppDelegate)?.hasStartedReactNative ?? false
    return started ? "minimized" : "headless"
  }

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    LndMobileScheduledSync.shared.registerBackgroundTasks()
    return true
  }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    // Only a newly created React host reads launch options for Linking.getInitialURL().
    let reusingHost = appDelegate.hasStartedReactNative
    appDelegate.hasStartedReactNative = true
    let launchOptions = connectionOptions.urlContexts.first.map {
      [UIApplication.LaunchOptionsKey.url: $0.url]
    }
    appDelegate.reactNativeFactory.startReactNative(
      withModuleName: "BlixtWallet",
      in: window,
      launchOptions: reusingHost ? nil : launchOptions
    )
    if reusingHost {
      self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    LndMobileScheduledSync.shared.reconcileScheduleIfNeeded()
  }
}

// On RN 0.88.1+, restore the default controller and JS updates. See UPSTREAM_FIXES.md#ios-status-bar.
private final class BlixtRootViewController: UIViewController {
  // Keep react-native-screens from forwarding the style to its active child.
  override var childForStatusBarStyle: UIViewController? { nil }
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func createRootViewController() -> UIViewController {
    BlixtRootViewController()
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
