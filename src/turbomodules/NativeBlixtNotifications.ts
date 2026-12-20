import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

export type NotificationSettings = { authorizationStatus: number };
export type PermissionOptions = { alert?: boolean; badge?: boolean; sound?: boolean };
export type Notification = { id?: string; title?: string; body?: string; sound: boolean };

export interface Spec extends TurboModule {
  getNotificationSettings(): Promise<NotificationSettings>;
  requestPermission(options: PermissionOptions): Promise<NotificationSettings>;
  displayNotification(notification: Notification): Promise<string>;
}

export default TurboModuleRegistry.getEnforcing<Spec>("NativeBlixtNotifications");
