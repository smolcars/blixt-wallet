// Select from the installed app's native build metadata. A shared Metro server
// can serve normal and fakeLND apps without environment variables or restarts.
const tools = require("../turbomodules/NativeBlixtTools").default;
module.exports =
  tools.getFlavor() === "fakelnd"
    ? require("react-native-turbo-lnd/mock")
    : require("blixt-turbo-lnd-native");
