import BackgroundTasks
import Foundation
import Security
import UIKit

private let syncLogTag = "[LndMobileScheduledSync]"
private let syncWorkHistoryKey = "syncWorkHistory"
private let scheduledSyncEnabledKey = "scheduledSyncEnabled"
private let lastScheduledSyncKey = "lastScheduledSync"
private let lastScheduledSyncAttemptKey = "lastScheduledSyncAttempt"
private let torEnabledKey = "torEnabled"
private let persistentServicesEnabledKey = "persistentServicesEnabled"

private enum SyncResult: String, Codable {
  case inProgress = "IN_PROGRESS"
  case earlyExitActivityRunning = "EARLY_EXIT_ACTIVITY_RUNNING"
  case successLndAlreadyRunning = "SUCCESS_LND_ALREADY_RUNNING"
  case successChainSynced = "SUCCESS_CHAIN_SYNCED"
  case failureStateTimeout = "FAILURE_STATE_TIMEOUT"
  case successActivityInterrupted = "SUCCESS_ACTIVITY_INTERRUPTED"
  case failureGeneral = "FAILURE_GENERAL"
  case failureChainSyncTimeout = "FAILURE_CHAIN_SYNC_TIMEOUT"
  case earlyExitPersistentServicesEnabled = "EARLY_EXIT_PERSISTENT_SERVICES_ENABLED"
  case earlyExitTorEnabled = "EARLY_EXIT_TOR_ENABLED"
  case failureKeychainDataStoreConflict = "FAILURE_KEYCHAIN_DATASTORE_CONFLICT"
}

private struct SyncWorkRecord: Codable {
  let id: String
  let timestamp: Int64
  let duration: Int64
  let result: SyncResult
  let errorMessage: String?
  let launchMode: String?

  enum CodingKeys: String, CodingKey {
    case id, timestamp, duration, result, errorMessage, launchMode
  }

  init(
    id: String,
    timestamp: Int64,
    duration: Int64,
    result: SyncResult,
    errorMessage: String? = nil,
    launchMode: String? = nil
  ) {
    self.id = id
    self.timestamp = timestamp
    self.duration = duration
    self.result = result
    self.errorMessage = errorMessage
    self.launchMode = launchMode
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    id = try container.decodeIfPresent(String.self, forKey: .id) ?? ""
    timestamp = try container.decode(Int64.self, forKey: .timestamp)
    duration = try container.decode(Int64.self, forKey: .duration)
    result = try container.decode(SyncResult.self, forKey: .result)
    let rawError = try container.decodeIfPresent(String.self, forKey: .errorMessage)
    errorMessage = (rawError?.isEmpty == false) ? rawError : nil
    let rawLaunchMode = try container.decodeIfPresent(String.self, forKey: .launchMode)
    launchMode = (rawLaunchMode?.isEmpty == false) ? rawLaunchMode : nil
  }
}

private enum LndWalletState: Int {
  case nonExisting = 0
  case locked = 1
  case unlocked = 2
  case rpcActive = 3
  case serverActive = 4
  case waitingToStart = 255
}

private enum ScheduledSyncError: LocalizedError {
  case message(String)

  var errorDescription: String? {
    switch self {
    case .message(let text): return text
    }
  }
}

@objc(LndMobileScheduledSync)
final class LndMobileScheduledSync: NSObject {
  @objc static let shared = LndMobileScheduledSync()

  private let stateLock = NSLock()
  private var registered = false
  private var running = false

  private var taskIdentifier: String {
    (Bundle.main.bundleIdentifier ?? "com.blixtwallet") + ".scheduled-sync"
  }

  private var syncInterval: TimeInterval {
    #if DEBUG
    return 15 * 60
    #else
    return 2 * 60 * 60
    #endif
  }

  @objc
  static func moduleName() -> String! {
    "LndMobileScheduledSync"
  }

  @objc
  static func requiresMainQueueSetup() -> Bool {
    false
  }

  /// Must be called during `application(_:didFinishLaunchingWithOptions:)` before it returns.
  func registerBackgroundTasks() {
    let shouldRegister: Bool = stateLock.withLock {
      guard !registered else { return false }
      registered = true
      return true
    }
    guard shouldRegister else { return }

    let identifier = taskIdentifier
    let ok = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { [weak self] task in
      guard let self, let processingTask = task as? BGProcessingTask else {
        task.setTaskCompleted(success: false)
        return
      }
      self.handleBackgroundTask(processingTask)
    }
    if ok {
      NSLog("%@ Registered BGProcessingTask: %@", syncLogTag, identifier)
    } else {
      NSLog("%@ Failed to register BGProcessingTask: %@", syncLogTag, identifier)
    }
  }

  func reconcileScheduleIfNeeded() {
    Task { [weak self] in
      guard let self else { return }
      let enabled = await self.isScheduledSyncEnabled()
      if !enabled {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: self.taskIdentifier)
        return
      }
      let pending = await self.hasPendingRequest()
      if !pending {
        _ = self.submitProcessingRequest()
      }
    }
  }

  @objc
  func startSyncWorker() {
    Task.detached(priority: .utility) { [weak self] in
      guard let self else { return }
      await self.runSyncWorker(backgroundTask: nil)
    }
  }

  @objc
  func scheduleSyncWorker() {
    _ = submitProcessingRequest()
  }

  @objc
  func stopScheduleSyncWorker() {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
    NSLog("%@ Cancelled BGProcessingTask: %@", syncLogTag, taskIdentifier)
  }

  @objc(setupScheduledSyncWork:rejecter:)
  func setupScheduledSyncWork(
    resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      try submitProcessingRequestThrowing()
      resolve(true)
    } catch let error as NSError where error.domain == BGTaskScheduler.errorDomain
      && error.code == BGTaskScheduler.Error.Code.unavailable.rawValue {
      // Simulator / Low Power Mode / Background App Refresh disabled.
      NSLog("%@ BGTaskScheduler unavailable on this device/environment: %@", syncLogTag, error.localizedDescription)
      resolve(true)
    } catch {
      reject("setup_scheduled_sync_failed", error.localizedDescription, error)
    }
  }

  @objc(removeScheduledSyncWork:rejecter:)
  func removeScheduledSyncWork(
    resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    stopScheduleSyncWorker()
    resolve(true)
  }

  @objc(checkScheduledSyncWorkStatus:rejecter:)
  func checkScheduledSyncWorkStatus(
    resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    if isRunning {
      resolve("RUNNING")
      return
    }
    BGTaskScheduler.shared.getPendingTaskRequests { [weak self] requests in
      guard let self else {
        resolve("WORK_NOT_EXIST")
        return
      }
      let exists = requests.contains { $0.identifier == self.taskIdentifier }
      resolve(exists ? "ENQUEUED" : "WORK_NOT_EXIST")
    }
  }

  private var isRunning: Bool {
    stateLock.withLock { running }
  }

  private func tryBeginRun() -> Bool {
    stateLock.withLock {
      guard !running else { return false }
      running = true
      return true
    }
  }

  private func endRun() {
    stateLock.withLock {
      running = false
    }
  }

  private func hasPendingRequest() async -> Bool {
    let identifier = taskIdentifier
    return await withCheckedContinuation { continuation in
      BGTaskScheduler.shared.getPendingTaskRequests { requests in
        continuation.resume(returning: requests.contains { $0.identifier == identifier })
      }
    }
  }

  @discardableResult
  private func submitProcessingRequest() -> Bool {
    do {
      try submitProcessingRequestThrowing()
      return true
    } catch {
      NSLog("%@ Could not submit BGProcessingTask %@: %@", syncLogTag, taskIdentifier, error.localizedDescription)
      return false
    }
  }

  private func submitProcessingRequestThrowing() throws {
    let request = BGProcessingTaskRequest(identifier: taskIdentifier)
    request.requiresNetworkConnectivity = true
    request.requiresExternalPower = false
    request.earliestBeginDate = Date(timeIntervalSinceNow: syncInterval)
    try BGTaskScheduler.shared.submit(request)
    NSLog("%@ Scheduled BGProcessingTask %@ in %.0fs", syncLogTag, taskIdentifier, syncInterval)
  }

  private func handleBackgroundTask(_ task: BGProcessingTask) {
    NSLog("%@ BGProcessingTask launched: %@", syncLogTag, task.identifier)

    // Reschedule the next periodic run if scheduled sync is still enabled.
    Task { [weak self] in
      guard let self else { return }
      if await self.isScheduledSyncEnabled() {
        _ = self.submitProcessingRequest()
      }
    }

    let completionLock = NSLock()
    var didComplete = false
    let finishTask: (Bool) -> Void = { success in
      let shouldFinish: Bool = completionLock.withLock {
        guard !didComplete else { return false }
        didComplete = true
        return true
      }
      guard shouldFinish else { return }
      task.setTaskCompleted(success: success)
    }

    let workerTask = Task.detached(priority: .utility) { [weak self] in
      guard let self else {
        finishTask(false)
        return
      }
      let success = await self.runSyncWorker(backgroundTask: task)
      finishTask(success)
    }

    task.expirationHandler = {
      NSLog("%@ BGProcessingTask expirationHandler fired", syncLogTag)
      workerTask.cancel()
    }
  }

  @discardableResult
  private func runSyncWorker(backgroundTask: BGProcessingTask?) async -> Bool {
    guard tryBeginRun() else {
      NSLog("%@ Sync worker already running, skipping overlapping trigger", syncLogTag)
      return true
    }
    defer { endRun() }

    let workId = UUID().uuidString
    let startTimeMs = Self.nowMs()
    let launchMode = await currentLaunchMode()
    var startedLndByWorker = false
    var recordedFinalStatus = false

    NSLog("%@ ------------------------------------", syncLogTag)
    NSLog("%@ Starting sync worker (%@, mode=%@)", syncLogTag, workId, launchMode)

    await createSyncWorkRecord(workId: workId, startTimeMs: startTimeMs, launchMode: launchMode)
    await setAsyncStorageItem(lastScheduledSyncAttemptKey, value: String(startTimeMs / 1000))

    let recordFinal: (SyncResult, String?) async -> Void = { result, errorMessage in
      recordedFinalStatus = true
      await self.updateSyncWorkRecord(
        workId: workId,
        startTimeMs: startTimeMs,
        result: result,
        errorMessage: errorMessage,
        launchMode: launchMode
      )
    }

    do {
      if await isAppInForeground() {
        NSLog("%@ App is in foreground, skipping sync", syncLogTag)
        await recordFinal(.earlyExitActivityRunning, nil)
        return true
      }

      if await getAsyncStorageBool(persistentServicesEnabledKey) {
        NSLog("%@ Persistent services enabled, skipping sync", syncLogTag)
        await recordFinal(.earlyExitPersistentServicesEnabled, nil)
        return true
      }

      if await getAsyncStorageBool(torEnabledKey) {
        NSLog("%@ Tor is enabled, skipping sync", syncLogTag)
        await recordFinal(.earlyExitTorEnabled, nil)
        return true
      }

      guard let lndDir = lndDirectoryPath() else {
        NSLog("%@ LND directory does not exist yet, skipping sync", syncLogTag)
        await recordFinal(.failureGeneral, "LND directory does not exist")
        return false
      }

      NSLog("%@ Retrieving wallet password from keychain", syncLogTag)
      let walletPassword = try getWalletPasswordFromKeychain()

      let statusBeforeStart = LndNativeBridge.getStatus()
      let isAlreadyRunning: Bool
      if statusBeforeStart != 0 {
        isAlreadyRunning = true
        NSLog("%@ LND already running (status=%d), reusing existing daemon", syncLogTag, statusBeforeStart)
      } else {
        isAlreadyRunning = try await startLnd(lndDir: lndDir)
        if !isAlreadyRunning {
          startedLndByWorker = true
        } else {
          NSLog("%@ LND was already running when sync worker started", syncLogTag)
        }
      }

      try Task.checkCancellation()

      // Subscribe to wallet state and wait up to 60s for unlock + RPC_ACTIVE/SERVER_ACTIVE.
      let unlockedOrActive = try await waitForWalletActive(walletPassword: walletPassword, timeoutSeconds: 60)
      if !unlockedOrActive {
        NSLog("%@ State timeout reached", syncLogTag)
        await recordFinal(.failureStateTimeout, nil)
        let keptRunning = await stopDaemonIfAppropriate(startedLndByWorker: startedLndByWorker)
        if startedLndByWorker && keptRunning {
          await recordFinal(.failureStateTimeout, "app started, daemon not stopped")
        }
        return true
      }

      try Task.checkCancellation()

      // Poll getInfo every 5s until syncedToChain == true or 60s timeout reached.
      NSLog("%@ Waiting for chain sync", syncLogTag)
      let chainSynced = try await waitForChainSync(timeoutSeconds: 60)
      if !chainSynced {
        NSLog("%@ Chain sync timeout reached", syncLogTag)
        await recordFinal(.failureChainSyncTimeout, nil)
        let keptRunning = await stopDaemonIfAppropriate(startedLndByWorker: startedLndByWorker)
        if startedLndByWorker && keptRunning {
          await recordFinal(.failureChainSyncTimeout, "app started, daemon not stopped")
        }
        return true
      }

      try await Task.sleep(nanoseconds: 1_000_000_000)

      await recordFinal(.successChainSynced, nil)
      await setAsyncStorageItem(lastScheduledSyncKey, value: String(Self.nowMs() / 1000))

      let keptRunning = await stopDaemonIfAppropriate(startedLndByWorker: startedLndByWorker)
      if startedLndByWorker && keptRunning {
        await recordFinal(.successChainSynced, "app started, daemon not stopped")
      }

      NSLog("%@ Sync worker finished", syncLogTag)
      NSLog("%@ ------------------------------------", syncLogTag)
      return true
    } catch is CancellationError {
      NSLog("%@ Sync worker cancelled (background task expired)", syncLogTag)
      let appActive = await isAppUsingLnd()
      if !recordedFinalStatus {
        if appActive {
          await recordFinal(.successActivityInterrupted, "app started, daemon not stopped")
        } else {
          await recordFinal(.failureChainSyncTimeout, "background task expired")
        }
      }
      _ = await stopDaemonIfAppropriate(startedLndByWorker: startedLndByWorker, maxWaitSeconds: 20)
      return false
    } catch {
      NSLog("%@ Fail in sync worker: %@", syncLogTag, error.localizedDescription)
      let message = error.localizedDescription
      await recordFinal(.failureGeneral, message)

      let keptRunning = await stopDaemonIfAppropriate(startedLndByWorker: startedLndByWorker)
      if startedLndByWorker && keptRunning {
        await recordFinal(.failureGeneral, "\(message) (app started, daemon not stopped)")
      }
      return startedLndByWorker && keptRunning
    }
  }

  // MARK: - LND Helpers

  private func lndDirectoryPath() -> String? {
    guard let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
      return nil
    }
    let lndDir = appSupport.appendingPathComponent("lnd", isDirectory: true)
    var isDir: ObjCBool = false
    guard FileManager.default.fileExists(atPath: lndDir.path, isDirectory: &isDir), isDir.boolValue else {
      return nil
    }
    return lndDir.path + "/"
  }

  private func startLnd(lndDir: String) async throws -> Bool {
    let args = "--nolisten --lnddir=\(lndDir)"
    NSLog("%@ Starting lnd", syncLogTag)
    return try await withCheckedThrowingContinuation { continuation in
      LndNativeBridge.startLnd(args) { error in
        if let error {
          if error.contains("lnd already started") {
            continuation.resume(returning: true)
          } else {
            continuation.resume(throwing: ScheduledSyncError.message("LND start failed: \(error)"))
          }
        } else {
          continuation.resume(returning: false)
        }
      }
    }
  }

  private func waitForWalletActive(walletPassword: String, timeoutSeconds: TimeInterval) async throws -> Bool {
    var streamToken: NSNumber?
    let stream = AsyncStream<LndWalletState> { continuation in
      let token = LndNativeBridge.subscribeState(
        onState: { data in
          if let state = Self.decodeWalletState(from: data) {
            NSLog("%@ Wallet state: %@", syncLogTag, String(describing: state))
            continuation.yield(state)
          }
        },
        onError: { error in
          if error.contains("EOF") {
            NSLog("%@ Got EOF in subscribeState", syncLogTag)
            continuation.finish()
            return
          }
          NSLog("%@ State stream error: %@", syncLogTag, error)
        }
      )
      streamToken = token
      continuation.onTermination = { _ in
        LndNativeBridge.unsubscribeState(token)
      }
    }
    defer {
      if let streamToken {
        LndNativeBridge.unsubscribeState(streamToken)
      }
    }

    let deadline = Date().addingTimeInterval(timeoutSeconds)
    var unlockSent = false

    return try await withThrowingTaskGroup(of: Bool.self) { group in
      group.addTask {
        for await state in stream {
          try Task.checkCancellation()
          switch state {
          case .nonExisting:
            throw ScheduledSyncError.message("Wallet does not exist")
          case .rpcActive, .serverActive:
            return true
          case .unlocked:
            if !unlockSent {
              return true
            }
          case .locked:
            if !unlockSent {
              unlockSent = true
              NSLog("%@ Wallet locked, attempting unlock", syncLogTag)
              try await self.unlockWallet(password: walletPassword)
            }
          case .waitingToStart:
            continue
          }
        }
        return false
      }

      group.addTask {
        let remaining = max(0, deadline.timeIntervalSinceNow)
        try await Task.sleep(nanoseconds: UInt64(remaining * 1_000_000_000))
        return false
      }

      let firstResult = try await group.next() ?? false
      group.cancelAll()
      return firstResult
    }
  }

  private func unlockWallet(password: String) async throws {
    var request = Lnrpc_UnlockWalletRequest()
    request.walletPassword = Data(password.utf8)
    let requestData = try request.serializedData()

    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      LndNativeBridge.unlockWallet(requestData) { error in
        if let error {
          continuation.resume(throwing: ScheduledSyncError.message("Unlock failed: \(error)"))
        } else {
          NSLog("%@ Wallet unlocked successfully", syncLogTag)
          continuation.resume()
        }
      }
    }
  }

  private func waitForChainSync(timeoutSeconds: TimeInterval) async throws -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
      try Task.checkCancellation()
      let info = try await getInfo()
      NSLog("%@ Chain sync status: %@", syncLogTag, info.syncedToChain ? "true" : "false")
      if info.syncedToChain {
        return true
      }
      let remaining = deadline.timeIntervalSinceNow
      if remaining <= 0 {
        break
      }
      let sleepSeconds = min(5.0, remaining)
      try await Task.sleep(nanoseconds: UInt64(sleepSeconds * 1_000_000_000))
    }
    return false
  }

  private func getInfo() async throws -> Lnrpc_GetInfoResponse {
    try await withCheckedThrowingContinuation { continuation in
      LndNativeBridge.getInfo(Data()) { data, error in
        if let error {
          continuation.resume(throwing: ScheduledSyncError.message("GetInfo failed: \(error)"))
          return
        }
        do {
          let info = try Lnrpc_GetInfoResponse(serializedData: data ?? Data())
          continuation.resume(returning: info)
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  /// Stops LND only if this worker started it and the UI/JS app has not started using LND.
  /// Returns `true` if the daemon was intentionally kept running (app took over or already owned LND).
  private func stopDaemonIfAppropriate(startedLndByWorker: Bool, maxWaitSeconds: TimeInterval = 120) async -> Bool {
    if !startedLndByWorker {
      return true
    }
    if await isAppUsingLnd() {
      NSLog("%@ App is active/started, skipping daemon stop", syncLogTag)
      return true
    }
    await stopDaemon(maxWaitSeconds: maxWaitSeconds)
    return false
  }

  private func stopDaemon(maxWaitSeconds: TimeInterval) async {
    let initialStatus = LndNativeBridge.getStatus()
    if initialStatus == 0 {
      NSLog("%@ lnd is already stopped, nothing to do", syncLogTag)
      return
    }

    do {
      try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
        LndNativeBridge.stopDaemon(Data()) { error in
          if let error {
            NSLog("%@ stopDaemon error: %@", syncLogTag, error)
            continuation.resume(throwing: ScheduledSyncError.message("stopDaemon failed: \(error)"))
          } else {
            NSLog("%@ stopDaemon acknowledged", syncLogTag)
            continuation.resume()
          }
        }
      }
    } catch {
      NSLog("%@ Failed to send stopDaemon RPC: %@", syncLogTag, error.localizedDescription)
    }

    NSLog("%@ Waiting for lnd to fully shut down...", syncLogTag)
    let deadline = Date().addingTimeInterval(maxWaitSeconds)
    while Date() < deadline {
      let status = LndNativeBridge.getStatus()
      if status == 0 {
        NSLog("%@ lnd has fully shut down", syncLogTag)
        return
      }
      // Don't check Task cancellation here so shutdown finishes even after expirationHandler cancels the Task.
      await Self.uncancellableSleep(milliseconds: 500)
    }
    NSLog("%@ Timeout waiting for lnd to shut down, status still: %d", syncLogTag, LndNativeBridge.getStatus())
  }

  private static func uncancellableSleep(milliseconds: Int) async {
    await withCheckedContinuation { continuation in
      DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .milliseconds(milliseconds)) {
        continuation.resume()
      }
    }
  }

  /// Decodes proto3 `lnrpc.SubscribeStateResponse { WalletState state = 1; }`.
  private static func decodeWalletState(from data: Data) -> LndWalletState? {
    if data.isEmpty {
      return .nonExisting
    }
    var index = data.startIndex
    var rawState = 0
    while index < data.endIndex {
      guard let tag = readVarint(from: data, index: &index) else { return nil }
      let fieldNumber = tag >> 3
      let wireType = tag & 0x07
      if fieldNumber == 1 && wireType == 0 {
        guard let value = readVarint(from: data, index: &index) else { return nil }
        rawState = Int(value)
      } else if wireType == 0 {
        guard readVarint(from: data, index: &index) != nil else { return nil }
      } else if wireType == 2 {
        guard let length = readVarint(from: data, index: &index) else { return nil }
        let skip = Int(length)
        guard data.distance(from: index, to: data.endIndex) >= skip else { return nil }
        index = data.index(index, offsetBy: skip)
      } else if wireType == 1 {
        guard data.distance(from: index, to: data.endIndex) >= 8 else { return nil }
        index = data.index(index, offsetBy: 8)
      } else if wireType == 5 {
        guard data.distance(from: index, to: data.endIndex) >= 4 else { return nil }
        index = data.index(index, offsetBy: 4)
      } else {
        return nil
      }
    }
    return LndWalletState(rawValue: rawState)
  }

  private static func readVarint(from data: Data, index: inout Data.Index) -> UInt64? {
    var result: UInt64 = 0
    var shift: UInt64 = 0
    while index < data.endIndex && shift < 64 {
      let byte = data[index]
      index = data.index(after: index)
      result |= UInt64(byte & 0x7F) << shift
      if (byte & 0x80) == 0 {
        return result
      }
      shift += 7
    }
    return nil
  }

  // MARK: - App State, Keychain & AsyncStorage

  private func isAppInForeground() async -> Bool {
    await MainActor.run {
      UIApplication.shared.applicationState != .background
    }
  }

  private func currentLaunchMode() async -> String {
    await MainActor.run {
      let started = (UIApplication.shared.delegate as? AppDelegate)?.hasStartedReactNative ?? false
      return started ? "minimized" : "headless"
    }
  }

  private func isAppUsingLnd() async -> Bool {
    await MainActor.run {
      let started = (UIApplication.shared.delegate as? AppDelegate)?.hasStartedReactNative ?? false
      return started || UIApplication.shared.applicationState != .background
    }
  }

  private func getWalletPasswordFromKeychain() throws -> String {
    let query: CFDictionary = [
      kSecClass: kSecClassInternetPassword,
      kSecAttrServer: "password",
      kSecReturnAttributes: kCFBooleanTrue!,
      kSecReturnData: kCFBooleanTrue!,
      kSecMatchLimit: kSecMatchLimitOne,
    ] as [CFString: Any] as CFDictionary

    var result: AnyObject?
    let status = SecItemCopyMatching(query, &result)
    if status == errSecItemNotFound {
      throw ScheduledSyncError.message("Password retrieval failed: item not found in keychain")
    }
    if status != errSecSuccess {
      throw ScheduledSyncError.message("Password retrieval failed: keychain status \(status)")
    }
    guard let dict = result as? [CFString: Any],
          let passwordData = dict[kSecValueData] as? Data,
          let password = String(data: passwordData, encoding: .utf8),
          !password.isEmpty else {
      throw ScheduledSyncError.message("Password retrieval failed: empty keychain value")
    }
    return password
  }

  private func isScheduledSyncEnabled() async -> Bool {
    await getAsyncStorageBool(scheduledSyncEnabledKey)
  }

  private func getAsyncStorageBool(_ key: String) async -> Bool {
    await getAsyncStorageItem(key) == "true"
  }

  private func getAsyncStorageItem(_ key: String) async -> String? {
    await withCheckedContinuation { continuation in
      let queue = RNCAsyncStorage.sharedInstance().methodQueue()
      queue.async {
        do {
          let values = try RNCAsyncStorage.sharedInstance().multiGet([key])
          continuation.resume(returning: values[key])
        } catch {
          NSLog("%@ Failed to read AsyncStorage key %@: %@", syncLogTag, key, error.localizedDescription)
          continuation.resume(returning: nil)
        }
      }
    }
  }

  private func setAsyncStorageItem(_ key: String, value: String) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      let queue = RNCAsyncStorage.sharedInstance().methodQueue()
      queue.async {
        do {
          try RNCAsyncStorage.sharedInstance().multiSet([[key, value]])
        } catch {
          NSLog("%@ Failed to write AsyncStorage key %@: %@", syncLogTag, key, error.localizedDescription)
        }
        continuation.resume()
      }
    }
  }

  private func createSyncWorkRecord(workId: String, startTimeMs: Int64, launchMode: String) async {
    let existing = await loadRecords()
    let newRecord = SyncWorkRecord(
      id: workId,
      timestamp: startTimeMs,
      duration: 0,
      result: .inProgress,
      launchMode: launchMode
    )
    let updated = Array((existing + [newRecord]).suffix(200))
    await saveRecords(updated)
  }

  private func updateSyncWorkRecord(
    workId: String,
    startTimeMs: Int64,
    result: SyncResult,
    errorMessage: String?,
    launchMode: String
  ) async {
    let duration = max(0, Self.nowMs() - startTimeMs)
    let existing = await loadRecords()
    let updated = existing.map { record -> SyncWorkRecord in
      if record.id == workId {
        return SyncWorkRecord(
          id: workId,
          timestamp: startTimeMs,
          duration: duration,
          result: result,
          errorMessage: errorMessage,
          launchMode: launchMode
        )
      }
      return record
    }
    await saveRecords(updated)
  }

  private func loadRecords() async -> [SyncWorkRecord] {
    guard let json = await getAsyncStorageItem(syncWorkHistoryKey),
          let data = json.data(using: .utf8) else {
      return []
    }
    do {
      return try JSONDecoder().decode([SyncWorkRecord].self, from: data)
    } catch {
      NSLog("%@ Failed to parse syncWorkHistory, starting fresh: %@", syncLogTag, error.localizedDescription)
      return []
    }
  }

  private func saveRecords(_ records: [SyncWorkRecord]) async {
    do {
      let data = try JSONEncoder().encode(records)
      if let json = String(data: data, encoding: .utf8) {
        await setAsyncStorageItem(syncWorkHistoryKey, value: json)
      }
    } catch {
      NSLog("%@ Failed to encode syncWorkHistory: %@", syncLogTag, error.localizedDescription)
    }
  }

  private static func nowMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000)
  }
}
