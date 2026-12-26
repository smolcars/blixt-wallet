import fs from "fs";
import { Config } from "./interface";

const configPath = process.env.LIGHTNING_BOX_CONFIG_PATH ?? "/config/config.json";
const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Config;

export default config;
