declare module "react-native-icloudstore" {
  export default class iCloudStorage {
    static setItem(key: string, value: string): Promise<void>;
    static getItem(key: string): Promise<string | null>;
  }
}
