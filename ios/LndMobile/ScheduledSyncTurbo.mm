#import "ScheduledSyncTurbo.h"
#import "LndNativeBridge.h"
#import <RNCAsyncStorage.h>
#import <react-native-turbo-lnd/liblnd.h>

#include <atomic>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

@interface LndMobileScheduledSync : NSObject
+ (instancetype)shared;
- (void)startSyncWorker;
- (void)scheduleSyncWorker;
- (void)stopScheduleSyncWorker;
- (void)setupScheduledSyncWork:(RCTPromiseResolveBlock)resolve
                      rejecter:(RCTPromiseRejectBlock)reject;
- (void)removeScheduledSyncWork:(RCTPromiseResolveBlock)resolve
                       rejecter:(RCTPromiseRejectBlock)reject;
- (void)checkScheduledSyncWorkStatus:(RCTPromiseResolveBlock)resolve
                            rejecter:(RCTPromiseRejectBlock)reject;
@end

namespace {

using OneShotBlock = void (^)(NSData * _Nullable data, NSString * _Nullable error);

struct StreamBlocks {
  void (^onState)(NSData *data);
  void (^onError)(NSString *error);
};

std::mutex gCallbackMutex;
std::atomic<uint64_t> gNextToken{1};
std::unordered_map<uint64_t, OneShotBlock> gOneShotCallbacks;
std::unordered_map<uint64_t, StreamBlocks> gStreamCallbacks;

void oneShotOnResponse(void *context, const char *data, int length) {
  uint64_t token = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(context));
  NSData *payload = (data != nullptr && length > 0)
      ? [NSData dataWithBytes:data length:static_cast<NSUInteger>(length)]
      : [NSData data];
  if (data != nullptr) {
    ::lndFree(const_cast<char *>(data));
  }

  OneShotBlock block = nil;
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    auto it = gOneShotCallbacks.find(token);
    if (it != gOneShotCallbacks.end()) {
      block = it->second;
      gOneShotCallbacks.erase(it);
    }
  }
  if (block != nil) {
    block(payload, nil);
  }
}

void oneShotOnError(void *context, const char *error) {
  uint64_t token = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(context));
  NSString *message = error != nullptr
      ? [NSString stringWithUTF8String:error]
      : @"Unknown LND error";
  if (message == nil) {
    message = @"Unknown LND error";
  }
  if (error != nullptr) {
    ::lndFree(const_cast<char *>(error));
  }

  OneShotBlock block = nil;
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    auto it = gOneShotCallbacks.find(token);
    if (it != gOneShotCallbacks.end()) {
      block = it->second;
      gOneShotCallbacks.erase(it);
    }
  }
  if (block != nil) {
    block(nil, message);
  }
}

void streamOnResponse(void *context, const char *data, int length) {
  uint64_t token = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(context));
  NSData *payload = (data != nullptr && length > 0)
      ? [NSData dataWithBytes:data length:static_cast<NSUInteger>(length)]
      : [NSData data];
  if (data != nullptr) {
    ::lndFree(const_cast<char *>(data));
  }

  void (^onState)(NSData *) = nil;
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    auto it = gStreamCallbacks.find(token);
    if (it != gStreamCallbacks.end()) {
      onState = it->second.onState;
    }
  }
  if (onState != nil) {
    onState(payload);
  }
}

void streamOnError(void *context, const char *error) {
  uint64_t token = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(context));
  NSString *message = error != nullptr
      ? [NSString stringWithUTF8String:error]
      : @"Unknown LND stream error";
  if (message == nil) {
    message = @"Unknown LND stream error";
  }
  if (error != nullptr) {
    ::lndFree(const_cast<char *>(error));
  }

  void (^onError)(NSString *) = nil;
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    auto it = gStreamCallbacks.find(token);
    if (it != gStreamCallbacks.end()) {
      onError = it->second.onError;
    }
  }
  if (onError != nil) {
    onError(message);
  }
}

CCallback registerOneShot(OneShotBlock block) {
  uint64_t token = gNextToken.fetch_add(1);
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    gOneShotCallbacks[token] = [block copy];
  }
  return CCallback{
      .onResponse = &oneShotOnResponse,
      .onError = &oneShotOnError,
      .responseContext = static_cast<uintptr_t>(token),
      .errorContext = static_cast<uintptr_t>(token),
  };
}

}  // namespace

@implementation LndNativeBridge

+ (int32_t)getStatus {
  return static_cast<int32_t>(::getStatus());
}

+ (void)startLnd:(NSString *)extraArgs
      completion:(void (^)(NSString * _Nullable error))completion {
  CCallback cb = registerOneShot(^(NSData * _Nullable data, NSString * _Nullable error) {
    (void)data;
    completion(error);
  });
  std::string argsStr(extraArgs.UTF8String != nullptr ? extraArgs.UTF8String : "");
  ::start(argsStr.data(), cb);
}

+ (NSNumber *)subscribeStateWithOnState:(void (^)(NSData *data))onState
                                onError:(void (^)(NSString *error))onError {
  uint64_t token = gNextToken.fetch_add(1);
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    gStreamCallbacks[token] = StreamBlocks{
        .onState = [onState copy],
        .onError = [onError copy],
    };
  }
  CRecvStream stream{
      .onResponse = &streamOnResponse,
      .onError = &streamOnError,
      .responseContext = static_cast<uintptr_t>(token),
      .errorContext = static_cast<uintptr_t>(token),
  };
  ::subscribeState(nullptr, 0, stream);
  return @(token);
}

+ (void)unsubscribeState:(NSNumber *)token {
  uint64_t rawToken = token.unsignedLongLongValue;
  std::lock_guard<std::mutex> lock(gCallbackMutex);
  gStreamCallbacks.erase(rawToken);
}

+ (void)unlockWallet:(NSData *)requestData
          completion:(void (^)(NSString * _Nullable error))completion {
  CCallback cb = registerOneShot(^(NSData * _Nullable data, NSString * _Nullable error) {
    (void)data;
    completion(error);
  });
  std::vector<char> buf(requestData.length);
  if (requestData.length > 0) {
    [requestData getBytes:buf.data() length:requestData.length];
  }
  ::unlockWallet(buf.empty() ? nullptr : buf.data(), static_cast<int>(buf.size()), cb);
}

+ (void)getInfo:(NSData *)requestData
     completion:(void (^)(NSData * _Nullable data, NSString * _Nullable error))completion {
  CCallback cb = registerOneShot(completion);
  std::vector<char> buf(requestData.length);
  if (requestData.length > 0) {
    [requestData getBytes:buf.data() length:requestData.length];
  }
  ::getInfo(buf.empty() ? nullptr : buf.data(), static_cast<int>(buf.size()), cb);
}

+ (void)stopDaemon:(NSData *)requestData
        completion:(void (^)(NSString * _Nullable error))completion {
  CCallback cb = registerOneShot(^(NSData * _Nullable data, NSString * _Nullable error) {
    (void)data;
    completion(error);
  });
  std::vector<char> buf(requestData.length);
  if (requestData.length > 0) {
    [requestData getBytes:buf.data() length:requestData.length];
  }
  ::stopDaemon(buf.empty() ? nullptr : buf.data(), static_cast<int>(buf.size()), cb);
}

+ (nullable NSString *)asyncStorageGetItem:(NSString *)key {
  // RNCAsyncStorage.multiGet:error: inserts [NSNull null] cast to (NSString *) for missing keys,
  // which crashes Swift's NSDictionary<NSString *, NSString *> bridging. Filter in Objective-C.
  NSError *error = nil;
  NSDictionary *values = [[RNCAsyncStorage sharedInstance] multiGet:@[key] error:&error];
  if (error != nil) {
    NSLog(@"[LndMobileScheduledSync] Failed to read AsyncStorage key %@: %@", key, error.localizedDescription);
    return nil;
  }
  if (values == nil) {
    return nil;
  }
  id value = values[key];
  return [value isKindOfClass:[NSString class]] ? (NSString *)value : nil;
}

+ (BOOL)asyncStorageSetItem:(NSString *)key
                      value:(NSString *)value
                      error:(NSError * _Nullable * _Nullable)error {
  return [[RNCAsyncStorage sharedInstance] multiSet:@[@[key, value]] error:error];
}

@end

@implementation ScheduledSyncTurbo

RCT_EXPORT_MODULE()

- (void)startSyncWorker {
  [[LndMobileScheduledSync shared] startSyncWorker];
}

- (void)scheduleSyncWorker {
  [[LndMobileScheduledSync shared] scheduleSyncWorker];
}

- (void)stopScheduleSyncWorker {
  [[LndMobileScheduledSync shared] stopScheduleSyncWorker];
}

- (void)setupScheduledSyncWork:(RCTPromiseResolveBlock)resolve
                         reject:(RCTPromiseRejectBlock)reject {
  [[LndMobileScheduledSync shared] setupScheduledSyncWork:resolve rejecter:reject];
}

- (void)removeScheduledSyncWork:(RCTPromiseResolveBlock)resolve
                          reject:(RCTPromiseRejectBlock)reject {
  [[LndMobileScheduledSync shared] removeScheduledSyncWork:resolve rejecter:reject];
}

- (void)checkScheduledSyncWorkStatus:(RCTPromiseResolveBlock)resolve
                               reject:(RCTPromiseRejectBlock)reject {
  [[LndMobileScheduledSync shared] checkScheduledSyncWorkStatus:resolve rejecter:reject];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeScheduledSyncTurboSpecJSI>(params);
}

@end
