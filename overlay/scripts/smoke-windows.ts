import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
if (args.length !== 2) throw new Error("Usage: bun scripts/smoke-windows.ts <overlay.exe> <screenshot folder>");
const [exe, shotDir] = args.map((path) => resolve(path));
const DEBUG_PORT = 9222;
const root = resolve(import.meta.dir, "..");
mkdirSync(shotDir, { recursive: true });

function start(cmd: string[], cwd: string, env: Record<string, string>) {
  return Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });
}

async function until<T>(what: string, probe: () => T | Promise<T>, timeoutMs = 20_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await Promise.resolve().then(probe).catch(() => null);
    if (value) return value;
    await Bun.sleep(200);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

async function connectToPage() {
  const url = await until("the overlay's page", async () => {
    const pages = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
    return pages.find((page: { type: string }) => page.type === "page")?.webSocketDebuggerUrl as string;
  }, 60_000);
  const socket = new WebSocket(url);
  const replies = new Map<number, (result: any) => void>();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(String(data));
    replies.get(id)?.(result);
  };
  await new Promise((opened) => (socket.onopen = opened));
  const call = (method: string, params: object) =>
    new Promise<any>((reply) => {
      replies.set(++lastId, reply);
      socket.send(JSON.stringify({ id: lastId, method, params }));
    });
  return {
    evaluate: async (expression: string) => (await call("Runtime.evaluate", { expression })).result.value,
    type: (text: string) => call("Input.insertText", { text }),
    async click(selector: string) {
      const { x, y } = JSON.parse(await this.evaluate(
        `(({ x, y, width, height }) => JSON.stringify({ x: x + width / 2, y: y + height / 2 }))(document.querySelector('${selector}').getBoundingClientRect())`,
      ));
      const at = { x, y, button: "left", clickCount: 1 };
      await call("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      await call("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
    },
    async enter() {
      const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
      await call("Input.dispatchKeyEvent", { type: "keyDown", ...key });
      await call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    },
  };
}

function powershell(script: string) {
  const { exitCode, stdout, stderr } = Bun.spawnSync(["powershell", "-NoProfile", "-Command", script]);
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString().trim();
}

const NATIVE = `
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public struct Rect { public int Left, Top, Right, Bottom; }
public static class Native {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
}
'@
[void][Native]::SetProcessDPIAware()
$window = [Native]::FindWindow([NullString]::Value, 'Digi-Shaker Overlay')
$r = New-Object Rect
[void][Native]::GetWindowRect($window, [ref]$r)
`;

function photograph(name: string) {
  powershell(`${NATIVE}
$image = New-Object Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
[Drawing.Graphics]::FromImage($image).CopyFromScreen($r.Left, $r.Top, 0, 0, $image.Size)
$image.Save('${join(shotDir, `${name}.png`)}')`);
}

function windowInfo() {
  return JSON.parse(powershell(`${NATIVE}
$a = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
@{ left = $r.Left; top = $r.Top; right = $r.Right; bottom = $r.Bottom; areaRight = $a.Right; areaBottom = $a.Bottom
   topmost = [bool]([Native]::GetWindowLong($window, -20) -band 8) } | ConvertTo-Json`));
}

function check(what: string, passed: boolean) {
  if (!passed) throw new Error(`Failed: ${what}`);
  console.log(`ok: ${what}`);
}

const device = start([process.execPath, "scripts/fake-esp32.ts"], root, { PORT: "18181" });
const dashboard = start([process.execPath, "server/index.ts"], join(root, "../dashboard"), {
  PORT: "14982", ESP32_HOST: "127.0.0.1", ESP32_PORT: "18181", DATA_DIR: mkdtempSync(join(tmpdir(), "shaker-")),
});
const overlay = start([exe], root, {
  WEBVIEW2_USER_DATA_FOLDER: mkdtempSync(join(tmpdir(), "overlay-")),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG_PORT}`,
});

try {
  const page = await connectToPage();
  const label = () => page.evaluate("document.querySelector('.label')?.textContent");
  const count = async () => Number((await page.evaluate("document.querySelector('.count')?.textContent"))?.replace("~", ""));
  const showsLabel = (text: string) => until(`label "${text}"`, async () => (await label()) === text);

  await showsLabel("Dashboard address");
  const info = windowInfo();
  console.log(info);
  check("the window is always on top", info.topmost);
  check("it starts in the bottom-right corner",
    info.right <= info.areaRight && info.areaRight - info.right < 60 &&
    info.bottom <= info.areaBottom && info.areaBottom - info.bottom < 60);
  photograph("1-address");

  check("the address field has focus", await page.evaluate("document.activeElement?.tagName === 'INPUT'"));
  await page.type("127.0.0.1:14982");
  await page.enter();
  await showsLabel("Idle");
  check("it connects and shows the idle shaker", (await count()) === 0);
  photograph("2-idle");

  await page.click(".toggle");
  await showsLabel("Shaking");
  await until("the count to rise", async () => (await count()) >= 8);
  check("a click starts the shaker and the count rises", true);
  photograph("3-shaking");

  await page.click(".toggle");
  await showsLabel("Idle");
  const stoppedAt = await count();
  await Bun.sleep(1500);
  check("a click stops the shaker and the count holds", stoppedAt >= 8 && (await count()) === stoppedAt);

  await page.click(".encounter");
  await until("the count to reset", async () => (await count()) === 0);
  await page.click(".toggle");
  await showsLabel("Shaking");
  await until("the count to rise again", async () => (await count()) >= 4);
  check("a marked encounter resets the count and the shaker starts again", true);
  const lastCount = await count();

  device.kill();
  await showsLabel("Shaker offline");
  check("a lost shaker shows as offline with the last count", (await count()) >= lastCount);
  photograph("4-offline");
} catch (error) {
  photograph("failure");
  throw error;
} finally {
  for (const child of [overlay, dashboard, device]) child.kill();
}
