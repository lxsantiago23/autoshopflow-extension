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
  | "vehicles"
  | "techActivities";

declare interface AsfMessage {
  __asf: true;
  resource: ShopbossResourceKey;
  records: unknown[];
}

declare type AsfWriteAction = "create_ro" | "attach_image_to_ro" | "book_slot";

declare interface AsfWriteCommand {
  commandId: string;
  action: AsfWriteAction;
  payload: Record<string, unknown>;
  issuedAt: number;
  expiresAt: number;
}

declare interface AsfWriteResult {
  commandId: string;
  ok: boolean;
  message: string;
  requiresManualStep?: boolean;
}
