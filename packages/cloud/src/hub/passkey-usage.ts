/**
 * Passkey use that the Hub can know from its own records.
 *
 * A passkey is known to be used by the device that added it and by every
 * active device that signed in with it. Devices created before sign-in
 * passkeys were recorded are marked unknown: they may have used any passkey,
 * so the UI must not claim that no other device uses it.
 */
export interface PasskeyUseDevice {
  id: string;
  label: string;
  revokedAt: number | null;
  signInPasskeyId: string | null;
  passkeySignInUnknown: boolean;
}

export interface PasskeyUsePasskey {
  id: string;
  deviceId: string;
}

export interface PasskeyKnownUse {
  usedBy: Array<{ deviceId: string; label: string }>;
  unknownUse: boolean;
}

export function knownPasskeyUse(
  passkey: Pick<PasskeyUsePasskey, "id" | "deviceId">,
  devices: readonly PasskeyUseDevice[],
  excludeDeviceId?: string,
): PasskeyKnownUse {
  const active = devices.filter(
    (device) => device.revokedAt === null && device.id !== excludeDeviceId,
  );
  const usedBy = active
    .filter(
      (device) =>
        device.id === passkey.deviceId || device.signInPasskeyId === passkey.id,
    )
    .map((device) => ({ deviceId: device.id, label: device.label }));
  const knownIds = new Set(usedBy.map((device) => device.deviceId));
  return {
    usedBy,
    unknownUse: active.some(
      (device) => device.passkeySignInUnknown && !knownIds.has(device.id),
    ),
  };
}

export function sameDeviceIds(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}
