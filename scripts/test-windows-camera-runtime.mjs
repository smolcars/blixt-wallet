import assert from "node:assert/strict";
import WebSocket from "ws";

// Run with Metro and a fresh Debug app. Does not initialize LND or touch wallet
// data. Optional --preview replaces the dev screen with an invalid-device
// Fabric test, then unmounts it. --live uses the first camera to exercise
// pause/resume and mount/unmount, leaving a preview for focus/resize checks.
// Neither mode starts LND. Restart the app afterwards.
const preview = process.argv.includes("--preview");
const live = process.argv.includes("--live");
assert(!(preview && live), "Choose either --preview or --live");
const targets = await fetch("http://localhost:8081/json/list").then((r) => r.json());
const target = targets.find((t) => t.appId?.startsWith("BlixtWallet_") && t.webSocketDebuggerUrl);
assert(target, "Launch the Windows Debug app first");
const socket = new WebSocket(target.webSocketDebuggerUrl, { origin: "http://localhost:8081" });
const pending = new Map();
let nextId = 0;
socket.on("message", (data) => {
  const message = JSON.parse(data);
  const callback = pending.get(message.id);
  if (callback) {
    pending.delete(message.id);
    message.error
      ? callback.reject(Error(message.error.message))
      : callback.resolve(message.result);
  }
});
const timeout = setTimeout(() => {
  console.error("Camera runtime check timed out");
  process.exit(1);
}, 60000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const evaluate = async (expression) => {
  const result = await new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(
      JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true },
      }),
    );
  });
  assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result?.value;
};
try {
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  for (let i = 0; i < 120; ++i) {
    if (await evaluate("typeof globalThis.__r === 'function'")) break;
    await delay(250);
  }
  await evaluate(String.raw`
    globalThis.__cameraReport = null;
    globalThis.__cameraModule = suffix => {
      const entry = [...__r.getModules()].find(([id,m]) =>
        (m.verboseName || "").replace(/\\/g,"/").endsWith(suffix));
      if (!entry) throw Error("Missing module: " + suffix);
      return __r(entry[0]);
    };
    (async () => {
      try {
        const status = __cameraModule("src/turbomodules/NativeLndmobileTools.ts").default;
        if (status.getStatus() !== 0) throw Error("Use a fresh app before starting LND");
        const camera = __cameraModule("windows/camera/src/NativeBlixtCamera.ts").default;
        const devices = await camera.getDevices();
        if (!devices.every(d => typeof d.id === 'string' && typeof d.name === 'string'))
          throw Error("Invalid device contract");
        // Requests webcam consent through Windows; any prompt is answered by
        // the user. Modern Windows does not need to open a camera for this.
        const permission = await camera.requestPermission();
        if (typeof permission !== 'boolean') throw Error("Invalid permission contract");
        globalThis.__cameraReport = {deviceCount: devices.length, permission};
      } catch (error) { globalThis.__cameraReport = {error: error.message}; }
    })(); undefined;
  `);
  let report;
  for (let i = 0; i < 160; ++i) {
    report = await evaluate("globalThis.__cameraReport");
    if (report) break;
    await delay(200);
  }
  assert(report && !report.error, report?.error ?? "No native camera result");
  if (preview) {
    await evaluate(String.raw`
      globalThis.__cameraErrors = [];
      globalThis.__cameraReads = 0;
      const React = __cameraModule("node_modules/react/index.js");
      const RN = __cameraModule("node_modules/react-native-windows/index.windows.js");
      const Preview = __cameraModule("windows/camera/src/BlixtCameraPreviewNativeComponent.ts").default;
      const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
      const roots = [...hook.renderers.keys()].flatMap(id => [...hook.getFiberRoots(id)]);
      if (roots.length !== 1) throw Error("Preview test needs one mounted root; restart the app first");
      globalThis.__cameraRootTag = roots[0].containerInfo.containerTag;
      if (typeof __cameraRootTag !== 'number') throw Error("Could not identify the Fabric surface");
      RN.AppRegistry.registerComponent("BlixtCameraRuntimeTest", () => () =>
        React.createElement(RN.View, {style:{flex:1,backgroundColor:'black'}},
          React.createElement(Preview, {style:{flex:1}, active:true, deviceID:'blixt-nonexistent-test-camera',
            onRead: () => { globalThis.__cameraReads++; },
            onCameraError: event => { globalThis.__cameraErrors.push(event.nativeEvent.message); }})));
      RN.AppRegistry.runApplication("BlixtCameraRuntimeTest", {rootTag:__cameraRootTag, initialProps:{}, fabric:true});
      undefined;
    `);
    for (let i = 0; i < 80; ++i) {
      if ((await evaluate("globalThis.__cameraErrors.length")) > 0) break;
      await delay(200);
    }
    const errors = await evaluate("globalThis.__cameraErrors");
    assert.equal(
      errors.length,
      1,
      "Expected one invalid-device Fabric error; keep the app foreground",
    );
    assert.equal(await evaluate("globalThis.__cameraReads"), 0);
    report.invalidDeviceEvent = errors[0];
    await evaluate(String.raw`
      const RN = __cameraModule("node_modules/react-native-windows/index.windows.js");
      const React = __cameraModule("node_modules/react/index.js");
      RN.AppRegistry.registerComponent("BlixtCameraRuntimeTest", () => () =>
        React.createElement(RN.Text, {style:{color:'white'}}, 'Camera runtime test passed. Restart Blixt.'));
      RN.AppRegistry.runApplication("BlixtCameraRuntimeTest", {rootTag:__cameraRootTag, initialProps:{}, fabric:true});
      undefined;
    `);
    await delay(500);
    assert.equal(await evaluate("globalThis.__cameraErrors.length"), 1);
  }
  if (live) {
    assert(
      report.permission && report.deviceCount > 0,
      "Live test needs camera access and a device",
    );
    await evaluate(String.raw`
      globalThis.__cameraErrors = [];
      globalThis.__cameraReads = 0;
      globalThis.__cameraLiveReady = false;
      (async () => {
        const React = __cameraModule("node_modules/react/index.js");
        const RN = __cameraModule("node_modules/react-native-windows/index.windows.js");
        const Preview = __cameraModule("windows/camera/src/BlixtCameraPreviewNativeComponent.ts").default;
        const Mask = __cameraModule("src/components/BarCodeMask.tsx").default;
        const devices = await __cameraModule("windows/camera/src/NativeBlixtCamera.ts").default.getDevices();
        const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
        const roots = [...hook.renderers.keys()].flatMap(id => [...hook.getFiberRoots(id)]);
        if (roots.length !== 1) throw Error("Restart the app before running the live test");
        RN.AppRegistry.registerComponent("BlixtCameraLiveTest", () => function CameraLiveTest() {
          const [state, setState] = React.useState({active: true, mounted: true});
          globalThis.__cameraSetState = setState;
          React.useEffect(() => { globalThis.__cameraLiveReady = true; }, []);
          return React.createElement(RN.View, {style:{flex:1,backgroundColor:'black'}},
            state.mounted && React.createElement(Preview, {
              style:RN.StyleSheet.absoluteFill, active:state.active, deviceID:devices[0].id,
              onRead: () => { globalThis.__cameraReads++; },
              onCameraError: event => { globalThis.__cameraErrors.push(event.nativeEvent.message); }
            }),
            React.createElement(Mask, {width:265,height:265,edgeColor:'#ff9900',showAnimatedLine:false}),
            React.createElement(RN.Text, {style:{position:'absolute',bottom:20,color:'white'}},
              'Camera lifecycle test — LND is stopped'));
        });
        RN.AppRegistry.runApplication("BlixtCameraLiveTest", {
          rootTag:roots[0].containerInfo.containerTag,initialProps:{},fabric:true
        });
      })().catch(error => { __cameraErrors.push(error.message); }); undefined;
    `);
    for (let i = 0; i < 40; ++i) {
      if (await evaluate("globalThis.__cameraLiveReady")) break;
      await delay(200);
    }
    assert(await evaluate("globalThis.__cameraLiveReady"), "Live test did not mount");
    await delay(2000);
    for (const mode of ["active", "mounted"]) {
      for (let cycle = 0; cycle < 8; ++cycle) {
        await evaluate(`__cameraSetState(s => ({...s, ${mode}: false})); undefined;`);
        await delay(250);
        await evaluate(`__cameraSetState(s => ({...s, ${mode}: true})); undefined;`);
        // Exercise both established streams and cancellation during startup.
        await delay(cycle % 2 === 0 ? 1000 : 100);
      }
    }
    await delay(2000);
    assert.deepEqual(await evaluate("globalThis.__cameraErrors"), []);
    report.pauseResumeCycles = 8;
    report.unmountRemountCycles = 8;
    report.preview = "Left active for manual focus, resize and full-frame inspection";
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearTimeout(timeout);
  socket.close();
}
