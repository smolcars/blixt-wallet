#import <BlixtTurboModules/BlixtTurboModules.h>
#import <CoreNFC/CoreNFC.h>

@interface BlixtNfc : NSObject <NativeBlixtNfcSpec, NFCNDEFReaderSessionDelegate>
@end

@implementation BlixtNfc {
  NFCNDEFReaderSession *_session;
  RCTPromiseResolveBlock _resolve;
  RCTPromiseRejectBlock _reject;
}

RCT_EXPORT_MODULE(BlixtNfc)

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeBlixtNfcSpecJSI>(params);
}

- (void)isAvailable:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve(@(NFCNDEFReaderSession.readingAvailable));
}

- (void)readTag:(NSString *)prompt resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self->_session || !NFCNDEFReaderSession.readingAvailable) {
      resolve(nil);
      return;
    }
    self->_resolve = [resolve copy];
    self->_reject = [reject copy];
    self->_session = [[NFCNDEFReaderSession alloc] initWithDelegate:self
                                                            queue:dispatch_get_main_queue()
                                         invalidateAfterFirstRead:YES];
    self->_session.alertMessage = prompt;
    [self->_session beginSession];
  });
}

- (void)readerSession:(NFCNDEFReaderSession *)session didDetectNDEFs:(NSArray<NFCNDEFMessage *> *)messages
{
  if (session != _session) return;
  NSMutableArray<NSString *> *values = [NSMutableArray array];
  for (NFCNDEFMessage *message in messages) {
    for (NFCNDEFPayload *record in message.records) {
      NSLocale *locale = nil;
      NSString *value = [record wellKnownTypeURIPayload].absoluteString ?:
                        [record wellKnownTypeTextPayloadWithLocale:&locale];
      if (value.length) [values addObject:value];
    }
  }
  _resolve(values);
  [self clearSession];
}

- (void)readerSession:(NFCNDEFReaderSession *)session didInvalidateWithError:(NSError *)error
{
  if (session != _session) return;
  if (error.code == NFCReaderSessionInvalidationErrorUserCanceled ||
      error.code == NFCReaderSessionInvalidationErrorSessionTimeout) {
    _resolve(nil);
  } else {
    _reject(@"NFC_READ", error.localizedDescription, error);
  }
  [self clearSession];
}

- (void)clearSession
{
  _session = nil;
  _resolve = nil;
  _reject = nil;
}

- (void)stop
{
  dispatch_async(dispatch_get_main_queue(), ^{
    if (!self->_session) return;
    [self->_session invalidateSession];
    self->_resolve(nil);
    [self clearSession];
  });
}

// Blixt only emulates an invoice tag on Android.
- (void)offerInvoice:(NSString *)invoice expiresAtMs:(double)expiresAtMs
             resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  resolve(@NO);
}

@end
