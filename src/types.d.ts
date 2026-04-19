/**
 * Ambient type declarations shared across content scripts + background.
 * Declared globally so classic-script content scripts don't need imports
 * (MV3 content scripts run as classic scripts, not ES modules).
 */

declare type ShopbossResourceKey =
  | "appointments"
  | "customers"
  | "employees"
  | "repairOrders"
  | "vehicles";

declare interface AsfMessage {
  __asf: true;
  resource: ShopbossResourceKey;
  records: unknown[];
}
