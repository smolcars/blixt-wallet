#import <BlixtTurboModules/BlixtTurboModules.h>
#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#import <UserNotifications/UserNotifications.h>
#import "BlixtWallet-Swift.h"

@interface BlixtNotificationsModule : NSObject <NativeBlixtNotificationsSpec>
@end

@implementation BlixtNotificationsModule {
  BlixtNotifications *_notifications;
}

+ (NSString *)moduleName { return @"NativeBlixtNotifications"; }
+ (BOOL)requiresMainQueueSetup { return NO; }

- (instancetype)init {
  if ((self = [super init])) {
    _notifications = [BlixtNotifications new];
  }
  return self;
}

- (void)getNotificationSettings:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject {
  [_notifications getNotificationSettings:resolve rejecter:reject];
}

- (void)requestPermission:(JS::NativeBlixtNotifications::PermissionOptions &)options
                  resolve:(RCTPromiseResolveBlock)resolve
                   reject:(RCTPromiseRejectBlock)reject {
  [_notifications requestPermission:@{
    @"alert": @(options.alert().value_or(true)),
    @"badge": @(options.badge().value_or(true)),
    @"sound": @(options.sound().value_or(true)),
  } resolver:resolve rejecter:reject];
}

- (void)displayNotification:(JS::NativeBlixtNotifications::Notification &)notification
                    resolve:(RCTPromiseResolveBlock)resolve
                     reject:(RCTPromiseRejectBlock)reject {
  NSMutableDictionary *content = [NSMutableDictionary new];
  content[@"id"] = notification.id_();
  content[@"title"] = notification.title();
  content[@"body"] = notification.body();
  content[@"sound"] = @(notification.sound());
  [_notifications displayNotification:content resolver:resolve rejecter:reject];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeBlixtNotificationsSpecJSI>(params);
}
@end
