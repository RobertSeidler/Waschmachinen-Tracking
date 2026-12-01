import { describe, expect, test } from "bun:test";
import { FIELDS, toFormValue, validateInput, type FieldDef } from "../src/config";

function field(key: string): FieldDef {
  const found = FIELDS.find((f) => f.key === key);
  if (!found) throw new Error(`Feld ${key} fehlt`);
  return found;
}

describe("Konfiguration", () => {
  test("Minuten werden in Millisekunden umgerechnet", () => {
    const result = validateInput(field("WASH_DONE_QUIET_MS"), "7");
    expect(result.ok).toBe(true);
    expect(result.value).toBe("420000");
  });

  test("Sekunden werden in Millisekunden umgerechnet", () => {
    const result = validateInput(field("WASH_MIN_RUN_MS"), "90");
    expect(result.ok).toBe(true);
    expect(result.value).toBe("90000");
  });

  test("gespeicherte ms erscheinen im Formular als Minuten", () => {
    expect(toFormValue(field("WASH_DONE_QUIET_MS"), "420000")).toBe("7");
    expect(toFormValue(field("WASH_MIN_RUN_MS"), "60000")).toBe("60");
  });

  test("Ports außerhalb des Bereichs werden abgelehnt", () => {
    expect(validateInput(field("SHELLY_PLUG_PORT"), "0").ok).toBe(false);
    expect(validateInput(field("SHELLY_PLUG_PORT"), "70000").ok).toBe(false);
    expect(validateInput(field("SERVER_HOST_PORT"), "3210").ok).toBe(true);
  });

  test("Text in Zahlenfeldern wird abgelehnt", () => {
    const result = validateInput(field("WASH_RUNNING_WATTS"), " fünfzehn ");
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
  });

  test("leere Shelly-IP wird abgelehnt", () => {
    expect(validateInput(field("SHELLY_PLUG_IP"), "   ").ok).toBe(false);
    expect(validateInput(field("SHELLY_PLUG_IP"), "192.168.178.210").ok).toBe(true);
  });

  test("IP mit Leerzeichen oder Sonderzeichen wird abgelehnt", () => {
    expect(validateInput(field("SHELLY_PLUG_IP"), "192.168.178.210 x").ok).toBe(false);
    expect(validateInput(field("SHELLY_PLUG_IP"), "192.168.1.50/24").ok).toBe(false);
  });

  test("Stillezeit bleibt in sinnvollen Grenzen", () => {
    expect(validateInput(field("WASH_DONE_QUIET_MS"), "0").ok).toBe(false);
    expect(validateInput(field("WASH_DONE_QUIET_MS"), "120").ok).toBe(true);
    expect(validateInput(field("WASH_DONE_QUIET_MS"), "121").ok).toBe(false);
  });

  test("Laufzeit-Prüfung lässt sich mit 0 abschalten", () => {
    const result = validateInput(field("WASH_MIN_RUN_MS"), "0");
    expect(result.ok).toBe(true);
    expect(result.value).toBe("0");
  });
});
