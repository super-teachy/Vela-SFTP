import { arrayBufferToBase64 } from './sftpCrypto';
import type { GlobalSharePublicMeta } from '../types/transfer';

export const DEFAULT_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeVarInt(value: number): number[] {
  const bytes: number[] = [];
  let v = value;
  do {
    let encodedByte = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) encodedByte |= 128;
    bytes.push(encodedByte);
  } while (v > 0);
  return bytes;
}

function encodeUtf8String(str: string): Uint8Array {
  const data = textEncoder.encode(str);
  const out = new Uint8Array(2 + data.length);
  out[0] = (data.length >> 8) & 0xff;
  out[1] = data.length & 0xff;
  out.set(data, 2);
  return out;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildMqttConnectPacket(clientId: string, keepAliveSec = 30): Uint8Array<ArrayBuffer> {
  const protoName = encodeUtf8String('MQTT');
  const flags = new Uint8Array([
    0x04, // Protocol Level 4 (MQTT 3.1.1)
    0x02, // Clean Session
    (keepAliveSec >> 8) & 0xff,
    keepAliveSec & 0xff,
  ]);
  const clientIdBytes = encodeUtf8String(clientId);
  const variableAndPayload = concatBytes(protoName, flags, clientIdBytes);
  const remaining = encodeVarInt(variableAndPayload.length);
  return concatBytes(new Uint8Array([0x10, ...remaining]), variableAndPayload);
}

function buildMqttSubscribePacket(packetId: number, topic: string): Uint8Array<ArrayBuffer> {
  const pidBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8String(topic);
  const qosByte = new Uint8Array([0x00]); // QoS 0
  const body = concatBytes(pidBytes, topicBytes, qosByte);
  const remaining = encodeVarInt(body.length);
  return concatBytes(new Uint8Array([0x82, ...remaining]), body);
}

function buildMqttPublishPacket(
  topic: string,
  payload: string,
  retain = false
): Uint8Array<ArrayBuffer> {
  const topicBytes = encodeUtf8String(topic);
  const payloadBytes = textEncoder.encode(payload);
  const body = concatBytes(topicBytes, payloadBytes);
  const remaining = encodeVarInt(body.length);
  const headerByte = retain ? 0x31 : 0x30; // PUBLISH QoS 0 (+ RETAIN if requested)
  return concatBytes(new Uint8Array([headerByte, ...remaining]), body);
}

function buildMqttPingPacket(): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2));
  out[0] = 0xc0;
  out[1] = 0x00;
  return out;
}

function buildMqttDisconnectPacket(): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2));
  out[0] = 0xe0;
  out[1] = 0x00;
  return out;
}

export async function encryptMqttPayload(
  aesKey: CryptoKey | undefined,
  payload: Record<string, unknown>
): Promise<string> {
  const json = JSON.stringify(payload);
  if (!aesKey) return json;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    textEncoder.encode(json)
  );
  return JSON.stringify({
    e: 1,
    iv: arrayBufferToBase64(iv.buffer),
    ct: arrayBufferToBase64(encrypted),
  });
}

export async function decryptMqttPayload(
  aesKey: CryptoKey | undefined,
  raw: string
): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && parsed.e === 1 && typeof parsed.iv === 'string' && typeof parsed.ct === 'string') {
      if (!aesKey) return null;
      const iv = base64ToBytes(parsed.iv);
      const ct = base64ToBytes(parsed.ct);
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
      return JSON.parse(textDecoder.decode(plainBuf)) as Record<string, unknown>;
    }
    return parsed;
  } catch {
    return null;
  }
}

export interface MqttConnection {
  publish: (topic: string, payload: string, retain?: boolean) => void;
  subscribe: (topic: string) => void;
  close: () => void;
}

/**
 * Connects to the first reachable MQTT-over-WebSocket broker from `DEFAULT_MQTT_BROKERS`
 * using raw MQTT 3.1.1 binary framing over WebSocket ('mqtt' subprotocol).
 */
export function connectMqttBroker(options: {
  onMessage: (topic: string, payload: string) => void;
  onReady?: (conn: MqttConnection) => void;
  onError?: (err: Error) => void;
  onClose?: () => void;
}): MqttConnection {
  let activeWs: WebSocket | null = null;
  let closed = false;
  let brokerIndex = 0;
  let packetId = 1;
  let pingTimer: number | null = null;
  let rxBuffer: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(0));
  const pendingSubscribes: string[] = [];
  const pendingPublishes: Array<{ topic: string; payload: string; retain: boolean }> = [];
  let connacked = false;

  const conn: MqttConnection = {
    publish(topic: string, payload: string, retain = false) {
      if (closed) return;
      if (!activeWs || activeWs.readyState !== WebSocket.OPEN || !connacked) {
        pendingPublishes.push({ topic, payload, retain });
        return;
      }
      activeWs.send(buildMqttPublishPacket(topic, payload, retain));
    },
    subscribe(topic: string) {
      if (closed) return;
      if (!activeWs || activeWs.readyState !== WebSocket.OPEN || !connacked) {
        pendingSubscribes.push(topic);
        return;
      }
      activeWs.send(buildMqttSubscribePacket(packetId++, topic));
    },
    close() {
      if (closed) return;
      closed = true;
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (activeWs) {
        try {
          if (activeWs.readyState === WebSocket.OPEN && connacked) {
            activeWs.send(buildMqttDisconnectPacket());
          }
          activeWs.close(1000, 'done');
        } catch {
          // ignore
        }
        activeWs = null;
      }
      options.onClose?.();
    },
  };

  const processRxBuffer = () => {
    while (rxBuffer.length >= 2) {
      const firstByte = rxBuffer[0];
      const packetType = (firstByte >> 4) & 0x0f;

      let multiplier = 1;
      let remainingLength = 0;
      let headerBytes = 1;
      let hasFullVarInt = false;
      for (let i = 1; i < rxBuffer.length && i <= 4; i++) {
        const b = rxBuffer[i];
        remainingLength += (b & 0x7f) * multiplier;
        headerBytes += 1;
        if ((b & 0x80) === 0) {
          hasFullVarInt = true;
          break;
        }
        multiplier *= 128;
      }
      if (!hasFullVarInt) break;

      const totalPacketLen = headerBytes + remainingLength;
      if (rxBuffer.length < totalPacketLen) break;

      const body = rxBuffer.slice(headerBytes, totalPacketLen);
      rxBuffer = rxBuffer.slice(totalPacketLen);

      if (packetType === 2) {
        // CONNACK
        if (body.length >= 2 && body[1] === 0) {
          connacked = true;
          for (const t of pendingSubscribes.splice(0)) {
            activeWs?.send(buildMqttSubscribePacket(packetId++, t));
          }
          for (const p of pendingPublishes.splice(0)) {
            activeWs?.send(buildMqttPublishPacket(p.topic, p.payload, p.retain));
          }
          options.onReady?.(conn);
        } else {
          activeWs?.close();
        }
      } else if (packetType === 3) {
        // PUBLISH
        if (body.length >= 2) {
          const topicLen = (body[0] << 8) | body[1];
          let pos = 2 + topicLen;
          if (pos <= body.length) {
            const topic = textDecoder.decode(body.slice(2, pos));
            const qos = (firstByte >> 1) & 0x03;
            if (qos > 0) pos += 2;
            const payload = textDecoder.decode(body.slice(pos));
            options.onMessage(topic, payload);
          }
        }
      }
    }
  };

  const tryConnectNext = () => {
    if (closed) return;
    if (brokerIndex >= DEFAULT_MQTT_BROKERS.length) {
      options.onError?.(new Error('Could not connect to any public MQTT WebSocket signaling broker.'));
      return;
    }

    const url = DEFAULT_MQTT_BROKERS[brokerIndex++];
    connacked = false;
    rxBuffer = new Uint8Array(new ArrayBuffer(0));

    try {
      const ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      activeWs = ws;

      const connectTimeout = window.setTimeout(() => {
        if (!connacked && !closed) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      }, 4500);

      ws.onopen = () => {
        if (closed) {
          ws.close();
          return;
        }
        const clientId = `vela_${Math.random().toString(36).slice(2, 10)}`;
        ws.send(buildMqttConnectPacket(clientId, 30));
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN && connacked) {
            ws.send(buildMqttPingPacket());
          }
        }, 20_000);
      };

      ws.onmessage = (evt) => {
        if (closed || !(evt.data instanceof ArrayBuffer)) return;
        const chunk = new Uint8Array(evt.data);
        rxBuffer = concatBytes(rxBuffer, chunk);
        processRxBuffer();
      };

      ws.onerror = () => {
        window.clearTimeout(connectTimeout);
      };

      ws.onclose = () => {
        window.clearTimeout(connectTimeout);
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed && !connacked) {
          tryConnectNext();
        } else if (!closed) {
          options.onClose?.();
        }
      };
    } catch {
      tryConnectNext();
    }
  };

  tryConnectNext();
  return conn;
}

export function mqttMetaTopic(shareId: string): string {
  return `velasftp/sig/${shareId}/meta`;
}

export function mqttSignalTopic(shareId: string): string {
  return `velasftp/sig/${shareId}`;
}

export async function publishMqttShareMeta(
  meta: GlobalSharePublicMeta
): Promise<{ close: () => void }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        conn.close();
        reject(new Error('MQTT signaling broker timed out while publishing share room.'));
      }
    }, 8000);

    const conn = connectMqttBroker({
      onMessage: () => {},
      onReady: (c) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        c.publish(mqttMetaTopic(meta.shareId), JSON.stringify(meta), true);
        resolve({ close: () => c.close() });
      },
      onError: (err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        }
      },
    });
  });
}

export async function fetchMqttShareMeta(shareId: string): Promise<GlobalSharePublicMeta> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const topic = mqttMetaTopic(shareId);
    const conn = connectMqttBroker({
      onReady: (c) => {
        c.subscribe(topic);
      },
      onMessage: (msgTopic, payload) => {
        if (settled || msgTopic !== topic) return;
        if (!payload.trim()) {
          settled = true;
          window.clearTimeout(timer);
          conn.close();
          reject(new Error('This direct P2P share link has been revoked or expired.'));
          return;
        }
        try {
          const parsed = JSON.parse(payload) as GlobalSharePublicMeta;
          if (parsed.expiresAt !== null && Date.now() > parsed.expiresAt) {
            settled = true;
            window.clearTimeout(timer);
            conn.close();
            reject(new Error('This direct P2P share link has expired.'));
            return;
          }
          settled = true;
          window.clearTimeout(timer);
          conn.close();
          resolve(parsed);
        } catch {
          // ignore malformed retained payload
        }
      },
      onError: (err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        }
      },
    });

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        conn.close();
        reject(
          new Error(
            'Share room not found or sender is offline. Ask the sender to keep Vela SFTP open.'
          )
        );
      }
    }, 6500);
  });
}

export function clearMqttShareMeta(shareId: string): void {
  const conn = connectMqttBroker({
    onMessage: () => {},
    onReady: (c) => {
      c.publish(mqttMetaTopic(shareId), '', true);
      window.setTimeout(() => c.close(), 400);
    },
    onError: () => {},
  });
  window.setTimeout(() => conn.close(), 5000);
}
