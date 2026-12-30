#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface LndNativeBridge : NSObject

+ (int32_t)getStatus;

+ (void)startLnd:(NSString *)extraArgs
      completion:(void (^)(NSString * _Nullable error))completion;

+ (NSNumber *)subscribeStateWithOnState:(void (^)(NSData *data))onState
                                onError:(void (^)(NSString *error))onError
    NS_SWIFT_NAME(subscribeState(onState:onError:));

+ (void)unsubscribeState:(NSNumber *)token;

+ (void)unlockWallet:(NSData *)requestData
          completion:(void (^)(NSString * _Nullable error))completion;

+ (void)getInfo:(NSData *)requestData
     completion:(void (^)(NSData * _Nullable data, NSString * _Nullable error))completion;

+ (void)stopDaemon:(NSData *)requestData
        completion:(void (^)(NSString * _Nullable error))completion;

+ (nullable NSString *)asyncStorageGetItem:(NSString *)key;

+ (BOOL)asyncStorageSetItem:(NSString *)key
                      value:(NSString *)value
                      error:(NSError * _Nullable * _Nullable)error;

@end

NS_ASSUME_NONNULL_END
