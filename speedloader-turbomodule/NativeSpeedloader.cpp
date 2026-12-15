#include "NativeSpeedloader.h"

#include "liblnd.h"
#include "blixtlog.h"

#include <mutex>

namespace {
using Promise = facebook::react::AsyncPromise<std::string>;
// liblnd's Speedloader is process-wide. Keep its request alive until the native
// terminal callback, including after cancellation has rejected the JS promise.
std::mutex requestMutex;
std::shared_ptr<Promise> activeRequest;

std::shared_ptr<Promise> takeRequest(void* context) {
  std::unique_ptr<std::shared_ptr<Promise>> owner(
      static_cast<std::shared_ptr<Promise>*>(context));
  auto request = *owner;
  std::lock_guard<std::mutex> lock(requestMutex);
  if (activeRequest == request) {
    activeRequest.reset();
  }
  return request;
}

void onResponse(void* context, const char* data, int length) {
  BLIXT_LOG_DEBUG("onResponse");
  takeRequest(context)->resolve(std::string(data, length));
}

void onError(void* context, const char* message) {
  BLIXT_LOG_DEBUG("onError " << message);
  takeRequest(context)->reject(facebook::react::Error(message));
}
} // namespace

namespace facebook::react {

NativeSpeedloaderModule::NativeSpeedloaderModule(std::shared_ptr<CallInvoker> jsInvoker)
    : NativeSpeedloaderCxxSpec(std::move(jsInvoker)) {}

facebook::react::AsyncPromise<std::string> NativeSpeedloaderModule::gossipSync(jsi::Runtime& rt, std::string serviceUrl, std::string cacheDir, std::string filesDir) {
  BLIXT_LOG_DEBUG("gossipSync");
  auto request = std::make_shared<Promise>(rt, jsInvoker_);
  {
    std::lock_guard<std::mutex> lock(requestMutex);
    if (activeRequest) {
      request->reject(Error("Gossip sync is already running"));
      return *request;
    }
    activeRequest = request;
  }
  // Either terminal callback consumes this owner. Each callback therefore
  // settles its own promise, never a newer request's promise.
  auto context = reinterpret_cast<uintptr_t>(new std::shared_ptr<Promise>(request));

  CCallback callback = {
      .onResponse = &onResponse,
      .onError = &onError,
      .responseContext = context,
      .errorContext = context
  };
  const char* networkType = "wifi";

  ::gossipSync((char*)serviceUrl.c_str(),  (char*)cacheDir.c_str(), (char*)filesDir.c_str(), (char*)networkType, callback);

  return *request;
}

void NativeSpeedloaderModule::cancelGossipSync(jsi::Runtime& rt) {
  BLIXT_LOG_DEBUG("cancelGossipSync");
  std::lock_guard<std::mutex> lock(requestMutex);
  if (activeRequest) {
    activeRequest->reject(Error("Gossip sync cancelled by user"));
    ::cancelGossipSync();
  }
}

} // namespace facebook::react
