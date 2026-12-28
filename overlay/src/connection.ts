import WebSocket from "@tauri-apps/plugin-websocket";

const HEARTBEAT_MS = 5000;

export interface Connection {
  send(message: object): void;
  close(): void;
}

export function openConnection(
  url: string,
  on: { opened(): void; message(text: string): void; closed(): void },
): Connection {
  let socket: WebSocket | undefined;
  let heard = true;
  let closed = false;

  // A connection that died while the PC slept reports nothing until something is sent.
  const heartbeat = setInterval(() => {
    if (!heard) return on.closed();
    heard = false;
    socket?.send({ type: "Ping", data: [] }).catch(on.closed);
  }, HEARTBEAT_MS);

  WebSocket.connect(url)
    .then((opened) => {
      if (closed) return opened.disconnect();
      socket = opened;
      heard = true;
      on.opened();
      socket.addListener((message) => {
        heard = true;
        switch (message.type) {
          case "Text":
            return on.message(message.data);
          case "Binary":
          case "Ping":
          case "Pong":
            return;
          // A broken stream arrives as a bare error string, not as a Close message.
          default:
            return on.closed();
        }
      });
    })
    .catch(on.closed);

  return {
    send: (message) => void socket?.send(JSON.stringify(message)).catch(on.closed),
    close() {
      closed = true;
      clearInterval(heartbeat);
      socket?.disconnect().catch(() => {});
    },
  };
}
