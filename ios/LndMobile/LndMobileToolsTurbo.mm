#import "LndMobileToolsTurbo.h"
#import <react-native-turbo-lnd/liblnd.h>

@implementation LndMobileToolsTurbo

RCT_EXPORT_MODULE()

- (NSNumber *)getStatus {
  return @(::getStatus());
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeLndmobileToolsSpecJSI>(params);
}

@end
