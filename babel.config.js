module.exports = (api) => {
  const platform = api.caller((caller) => caller?.platform);
  const desktop = platform === "macos" || platform === "windows";
  const desktopRequire = (name) => require.resolve(`./${platform}/node_modules/${name}`);
  return {
    presets: [desktop
      ? desktopRequire("@react-native/babel-preset")
      : "module:@react-native/babel-preset"],
    plugins: [
      [
        desktop ? desktopRequire("babel-plugin-react-compiler") : "babel-plugin-react-compiler",
        {
          logger: {
            logEvent: (filename, event) => {
              if (event.kind === "CompileSuccess") {
                console.log("✨ React Compiler successfully compiled: ", filename);
              }
              if (event.kind === "CompileError") {
                console.warn("⚠️ React Compiler failed to compile: " + filename);
                console.warn(filename, JSON.stringify(event, null, 2));
              }
            },
          },
        },
      ],
      desktop ? desktopRequire("@babel/plugin-transform-export-namespace-from") : "@babel/plugin-transform-export-namespace-from",
      desktop ? desktopRequire("react-native-worklets/plugin") : "react-native-worklets/plugin",
    ],
  };
};
