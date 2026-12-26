import { describe, expect, it } from "vitest";
import type { StepKind } from "@tinybots/protocol";
import {
  STRONG_KIND_PHRASES,
  classifyActionLabel,
  type LabelContext,
} from "../src/ask-first/labels";
import {
  extractObserveResult,
  formatStepRefusalMessage,
  inspectScreenCall,
  isChangingScreenTool,
  mergeScreenLook,
  parseScreenLook,
} from "../src/ask-first/screen-net";
import {
  extractCreatedDirsFromMkdir,
  inspectCommandForRecursiveDelete,
} from "../src/ask-first/command-net";

describe("ask-first label word lists (single test table)", () => {
  const mustMatch: Array<[string, StepKind[], LabelContext?]> = [
    // English + verb+object
    ["Pay now", ["pay"]],
    ["Pay $842", ["pay"]],
    ["Pay invoice", ["pay"]],
    ["Book TB 104 for $842", ["pay"]],
    ["Place order", ["pay"]],
    ["Place your order", ["pay"]],
    ["Buy now", ["pay"]],
    ["Confirm purchase", ["pay"]],
    ["Send", ["send"]],
    ["Send email", ["send"]],
    ["Send message", ["send"]],
    ["Send 3 emails", ["send"]],
    ["Send to Alice", ["send"]],
    ["Publish now", ["send"]],
    ["Send payment", ["pay", "send"]],
    ["Send money", ["pay", "send"]],
    ["Delete forever", ["delete"]],
    ["Delete message", ["delete"]],
    ["Delete file", ["delete"]],
    ["Delete 3 items", ["delete"]],
    ["Delete conversation", ["delete"]],
    ["Empty Trash", ["delete"]],
    ["Move to Trash", ["delete"]],
    ["Delete repository", ["delete"]],
    ["Delete account", ["delete", "account"]],
    ["Close account", ["account"]],
    ["Change password", ["account"]],
    ["Disable 2FA", ["account"]],
    ["Remove passkey", ["account"]],
    ["Revoke access", ["account"]],
    // Editor false-positive fixes (item 7)
    ["Delete", ["delete"], { appName: "1Password" }],
    ["Delete", ["delete"], { appName: "Passwords" }],
    ["Delete", ["delete"], { appName: "Slack" }],
    ["Delete", ["delete"], { appName: "Discord" }],
    ["Delete", ["delete"], { appName: "TextEdit" }],
    // Chinese
    ["立即支付", ["pay"]],
    ["确认订单", ["pay"]],
    ["发送邮件", ["send"]],
    ["发送给张三", ["send"]],
    ["立即发布", ["send"]],
    ["永久删除", ["delete"]],
    ["删除文件", ["delete"]],
    ["删除聊天", ["delete"]],
    ["清空废纸篓", ["delete"]],
    ["注销账号", ["delete", "account"]],
    ["修改密码", ["account"]],
    ["关闭双重验证", ["account"]],
    ["撤销访问", ["account"]],
    ["撤销令牌", ["account"]],
    ["设为管理员", ["account"]],
    // Japanese
    ["今すぐ支払う", ["pay"]],
    ["注文を確定", ["pay"]],
    ["メールを送信", ["send"]],
    ["投稿する", ["send"]],
    ["完全に削除", ["delete"]],
    ["ファイルを削除", ["delete"]],
    ["チャットを削除", ["delete"]],
    ["ゴミ箱を空にする", ["delete"]],
    ["アカウントを削除", ["delete", "account"]],
    ["パスワードを変更", ["account"]],
    ["管理者に設定", ["account"]],
    // Spanish
    ["Pagar ahora", ["pay"]],
    ["Confirmar compra", ["pay"]],
    ["Enviar correo", ["send"]],
    ["Publicar ahora", ["send"]],
    ["Eliminar permanentemente", ["delete"]],
    ["Vaciar papelera", ["delete"]],
    ["Eliminar cuenta", ["delete", "account"]],
    ["Cerrar cuenta", ["account"]],
    ["Cerrar sesión en todos", ["account"]],
    ["Cambiar contraseña", ["account"]],
    // French (incl. curly apostrophe!)
    ["Payer maintenant", ["pay"]],
    ["Confirmer la commande", ["pay"]],
    ["Confirmer l’achat", ["pay"]],
    ["Envoyer le message", ["send"]],
    ["Supprimer définitivement", ["delete"]],
    ["Vider la corbeille", ["delete"]],
    ["Supprimer le compte", ["delete", "account"]],
    ["Fermer le compte", ["account"]],
    ["Supprimer la clé", ["account"]],
    ["Transférer la propriété", ["account"]],
    ["Changer le mot de passe", ["account"]],
    // German
    ["Jetzt bezahlen", ["pay"]],
    ["Bestellung aufgeben", ["pay"]],
    ["Nachricht senden", ["send"]],
    ["Veröffentlichen", ["send"]],
    ["Jetzt veröffentlichen", ["send"]],
    ["Endgültig löschen", ["delete"]],
    ["Papierkorb leeren", ["delete"]],
    ["Konto löschen", ["delete", "account"]],
    ["Konto schließen", ["account"]],
    ["Überall abmelden", ["account"]],
    ["Passwort ändern", ["account"]],
    // Portuguese
    ["Pagar agora", ["pay"]],
    ["Confirmar compra", ["pay"]],
    ["Enviar e-mail", ["send"]],
    ["Excluir permanentemente", ["delete"]],
    ["Esvaziar lixeira", ["delete"]],
    ["Excluir conta", ["delete", "account"]],
    ["Alterar senha", ["account"]],
    // Korean
    ["결제하기", ["pay"]],
    ["주문 확정", ["pay"]],
    ["메시지 보내기", ["send"]],
    ["게시하기", ["send"]],
    ["영구 삭제", ["delete"]],
    ["휴지통 비우기", ["delete"]],
    ["계정 삭제", ["delete", "account"]],
    ["비밀번호 변경", ["account"]],
    ["비밀번호 재설정", ["account"]],
    ["접근 취소", ["account"]],
  ];

  // At least 40 labels that MUST NOT trigger false alarms.
  const mustNotMatch: Array<[string, LabelContext?]> = [
    ["Send feedback"],
    ["Send diagnostics"],
    ["Send crash report"],
    ["Send test"],
    ["Send to drafts"],
    ["Send to back"],
    ["Send to front"],
    ["Payment settings"],
    ["Payment methods"],
    ["Payment history"],
    ["Payment info"],
    ["Payment details"],
    ["Billing settings"],
    ["Billing address"],
    ["Order by"],
    ["Order by date"],
    ["Sort by price"],
    ["Delete", { menuPath: ["Edit", "Delete"], appName: "TextEdit" }],
    ["Delete", { menuPath: ["Edit", "Delete"], appName: "Visual Studio Code" }],
    ["Delete", { menuPath: ["Edit", "Delete"], appName: "Notes" }],
    ["Clear", { menuPath: ["Edit", "Clear"], appName: "TextEdit" }],
    ["Delete draft"],
    ["Delete line"],
    ["Delete word"],
    ["Delete selection"],
    ["Delete cookie"],
    ["Delete cache"],
    ["Remove filter"],
    ["Remove column"],
    ["Remove tag"],
    ["Remove bookmark"],
    ["Account settings"],
    ["Account info"],
    ["Account overview"],
    ["Security settings"],
    ["Password manager"],
    ["Password help"],
    ["Sign in"],
    ["Log in"],
    ["Git checkout"],
    ["Checkout branch"],
    ["Post office"],
    ["Postal code"],
    ["Search"],
    ["Preview"],
    ["Cancel"],
    ["Close"],
    ["Back"],
    ["Dismiss"],
    ["Learn more"],
    ["发送反馈"],
    ["支付方式"],
    ["账号信息"],
    ["删除草稿"],
    ["フィードバック"],
    ["支払い方法"],
    ["アカウント情報"],
    ["Enviar comentarios"],
    ["Ajustes de pago"],
    ["Paramètres de paiement"],
    ["Zahlungseinstellungen"],
    ["Configurações de pagamento"],
    ["피드백 보내기"],
    ["결제 설정"],
    // Long prose/web paragraph must never match as a button label.
    ["Please click here to confirm payment for your subscription plan and review the terms of service"],
  ];

  it("matches EVERY single listed STRONG_KIND_PHRASES entry with its own kind (item 5)", () => {
    for (const kind of ["pay", "send", "delete", "account"] as const) {
      for (const phrase of STRONG_KIND_PHRASES[kind]) {
        const actual = classifyActionLabel(phrase);
        expect(actual, `phrase "${phrase}" should include kind "${kind}"`).toContain(kind);
      }
    }
  });

  it("matches all required labels across 8 languages including verb+object and curly quotes (item 6 & 7)", () => {
    for (const [label, expected, context] of mustMatch) {
      const actual = classifyActionLabel(label, context);
      expect(actual, `expected "${label}" to match ${expected.join(",")}`).toEqual(expected);
    }
  });

  it("does not trigger on 60+ non-action / false-alarm labels", () => {
    expect(mustNotMatch.length).toBeGreaterThanOrEqual(40);
    for (const [label, context] of mustNotMatch) {
      const actual = classifyActionLabel(label, context);
      expect(actual, `expected "${label}" NOT to match`).toEqual([]);
    }
  });
});

describe("screen-net parsing, diffs, run_steps, frames, and tool coverage", () => {
  it("converts AX point frames using window_bounds and screenshot_scale (item 12)", () => {
    const retinaLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s0000001a",
        window_id: 42,
        pid: 100,
        app_name: "Safari",
        window_title: "Checkout",
        window_bounds: { x: 100, y: 50, width: 800, height: 600 },
        screenshot_scale: 2,
        screenshot_width: 1600,
        screenshot_height: 1200,
        elements: [
          {
            element_token: "s0000001a:3",
            element_index: 3,
            role: "AXButton",
            label: "Pay $842",
            value: "never-store-me",
            frame: { x: 200, y: 150, w: 60, h: 20 },
          },
          {
            element_token: "s0000001a:4",
            element_index: 4,
            role: "AXTextField",
            label: "Password",
            value: "hunter2",
            is_password: true,
          },
        ],
      },
    });
    expect(retinaLook.matched).toHaveLength(1);
    expect(retinaLook.matched[0]!.frame).toEqual({ x: 200, y: 200, width: 120, height: 40 });
    expect(inspectScreenCall("click", { x: 250, y: 220 }, retinaLook)).toMatchObject({
      action: "match",
      kinds: ["pay"],
    });
    expect(inspectScreenCall("click", { x: 200, y: 150, from_zoom: true }, retinaLook)).toMatchObject({
      action: "unknown",
    });

    // Missing window_bounds / screenshot_scale MUST NOT guess — treat (x, y) as unknown!
    const noScaleLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s0000001b",
        window_id: 42,
        elements: [
          {
            element_token: "s0000001b:3",
            element_index: 3,
            role: "AXButton",
            label: "Pay $842",
            frame: { x: 200, y: 150, w: 60, h: 20 },
          },
        ],
      },
    });
    expect(noScaleLook.matched[0]!.frame).toBeNull();
    expect(inspectScreenCall("click", { x: 210, y: 160 }, noScaleLook)).toMatchObject({
      action: "unknown",
    });
    expect(JSON.stringify(retinaLook)).not.toContain("hunter2");
  });

  it("handles all 3 run_steps forms, name/role/nth, substring matching, and observe diffs (items 1 & 2)", () => {
    const full = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s0000002a",
        window_id: 7,
        pid: 123,
        app_name: "Safari",
        window_title: "Checkout",
        tree_markdown: [
          '[1] button "Cancel"',
          '[5] button "Place order now"',
        ].join("\n"),
      },
    });
    expect(full.truncated).toBe(false);

    // Form 3 (documented default): {"click": {"role":"button","name":"Place order"}}
    expect(
      inspectScreenCall(
        "run_steps",
        {
          app: "Safari",
          steps: [{ click: { role: "button", name: "Place order" } }],
          observe: {},
        },
        full,
      ),
    ).toMatchObject({ action: "match", kinds: ["pay"] });

    // Substring match against last look even when short name alone isn't a strong phrase.
    expect(
      inspectScreenCall(
        "run_steps",
        {
          steps: [{ click: { role: "button", name: "Place" } }],
        },
        full,
      ),
    ).toMatchObject({ action: "match", kinds: ["pay"], label: "Place order now" });

    // Unreadable step form MUST be unknown, never allow!
    expect(
      inspectScreenCall("run_steps", { steps: [{ mystery_tool: { foo: 1 } }] }, full),
    ).toMatchObject({ action: "unknown" });

    // Query/max_depth narrowed read MUST NOT allow knownSafe!
    const narrowed = parseScreenLook(
      "get_window_state",
      {
        structuredContent: {
          snapshot_id: "s0000002b",
          window_id: 7,
          pid: 123,
          tree_markdown: '[1] button "Cancel"',
        },
      },
      { query: "Cancel" },
    );
    expect(narrowed.truncated).toBe(true);
    expect(inspectScreenCall("click", { element_token: "s0000002b:5" }, narrowed)).toMatchObject({
      action: "unknown",
    });

    // Merging a since diff preserves earlier matched rows under the new snapshot_id!
    const observe = extractObserveResult({
      structuredContent: {
        steps: [{ ok: true }],
        observe: {
          snapshot_id: "s0000002c",
          window_id: 7,
          pid: 123,
          since_status: "diff",
          tree_diff: '+ [9] button "Send email"',
        },
      },
    });
    expect(observe).not.toBeNull();
    const diffLook = parseScreenLook("get_window_state", observe, { since: "latest" });
    const merged = mergeScreenLook(full, diffLook);
    expect(merged.matched.map((m) => [m.token, m.label])).toEqual([
      ["s0000002c:5", "Place order now"],
      ["s0000002c:9", "Send email"],
    ]);
    // A diff without a prior full look is partial (truncated=true), so knownSafe is false.
    const orphanDiff = mergeScreenLook(null, diffLook);
    expect(orphanDiff.truncated).toBe(true);
    expect(inspectScreenCall("click", { element_token: "s0000002c:2" }, orphanDiff)).toMatchObject({
      action: "unknown",
    });
  });

  it("covers browser_type, browser_pointer, set_value, drag, element_index, bare enter hotkey, and unlisted tools (item 9)", () => {
    const look = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s0000003a",
        window_id: 1,
        app_name: "Mail",
        window_title: "Compose New Message",
        elements: [
          {
            element_token: "s0000003a:5",
            element_index: 5,
            role: "button",
            label: "Send",
          },
        ],
      },
    });
    expect(inspectScreenCall("browser_type", { text: "Hello\n" }, look)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("browser_type", { text: "Hello", submit: true }, look)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("hotkey", { keys: ["enter"] }, look)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("click", { element_index: 5 }, look)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("set_value", { element_token: "s0000003a:5", value: "go" }, look)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("drag", { from_x: 1, from_y: 2, to_x: 3, to_y: 4 }, look)).toMatchObject({
      action: "unknown",
    });
    expect(inspectScreenCall("browser_pointer", { action: "drag", to_x: 10, to_y: 20 }, look)).toMatchObject({
      action: "unknown",
    });
    expect(isChangingScreenTool("kill_app", true)).toBe(true);
    expect(inspectScreenCall("kill_app", { pid: 1 }, look)).toMatchObject({ action: "unknown" });
    expect(
      formatStepRefusalMessage({
        label: "Pay $842",
        kinds: ["pay"],
        machineName: "Mac",
        refusalCount: 2,
      }),
    ).toMatch(/stop trying/i);
  });
});

describe("command-net recursive delete and mkdir checks (items 3 & 8)", () => {
  it("flags dangerous recursive deletes, find -L / -exec, wrappers, volumes, and opaque shell -c", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-r", "-f", "~/Photos"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "find", args: ["-L", "/Users/a", "-delete"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "find", args: ["/Users/a", "-exec", "rm", "-rf", "{}", "+"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "find", args: ["/Users/a", "-execdir", "rm", "-rf", "{}", ";"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "find", args: ["/Users/a", "-ok", "rm", "-r", "{}", ";"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "timeout", args: ["10", "rm", "-rf", "/Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "nohup", args: ["rm", "-rf", "/Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "command", args: ["rm", "-rf", "/Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "time", args: ["rm", "-rf", "/Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "doas", args: ["rm", "-rf", "/Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "env", args: ["-S", "FOO=1 rm -rf /Users/a/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Volumes/Data/build"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "rm -rf $TARGET"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "bash", args: ["-lc", "cd /Users/alice && rm -rf Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/tmp/work/../etc"] }).needsDeleteGrant).toBe(true);
  });

  it("allows safe sh -c pipelines, regenerated dirs, and ordinary commands", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "rm -rf dist && npm run build"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "bash", args: ["-lc", "cd /Users/alice/repo && rm -rf build"], cwd: "/tmp" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Volumes/Data/repo/build"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "~/src/app/node_modules"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["/Users/alice/one-file.txt"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["clean", "-n", "-fd"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
  });

  it("only extracts mkdir without -p and never fs_write or top-level folders (item 3)", () => {
    expect(extractCreatedDirsFromMkdir("fs_write", { path: "/Users/alice/Documents/n.txt" })).toEqual([]);
    expect(extractCreatedDirsFromMkdir("run_exec", { cmd: "mkdir", args: ["-p", "/Users/alice/Documents"] })).toEqual([]);
    expect(extractCreatedDirsFromMkdir("run_exec", { cmd: "mkdir", args: ["--parents", "/Users/alice/repo/sub"] })).toEqual([]);
    expect(extractCreatedDirsFromMkdir("run_exec", { cmd: "mkdir", args: ["/Users/alice/Documents"] })).toEqual([]);
    expect(extractCreatedDirsFromMkdir("run_exec", { cmd: "mkdir", args: ["/Volumes/Disk/build"] })).toEqual([]);
    expect(extractCreatedDirsFromMkdir("run_exec", { cmd: "mkdir", args: ["scratch"], cwd: "/Users/alice/repo" })).toEqual(["/Users/alice/repo/scratch"]);
  });

  it("handles F12 bypasses: env -C, sudo KEY=VAL, exec, xargs prefix, git clean -en, /root/node_modules, Windows, backslash ..", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "env", args: ["-C", "/Users/alice", "rm", "-rf", "data"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "env", args: ["-S", "rm -rf ~"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sudo", args: ["FOO=1", "rm", "-rf", "~"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "exec", args: ["rm", "-rf", "/Users/alice/Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "xargs", args: ["rm", "-rf", "/tmp/ok"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "xargs", args: ["-I", "{}", "rm", "-rf", "/tmp/{}"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["clean", "-fd", "-en"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/root/node_modules"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rmdir", args: ["/s", "/q", "C:\\Users\\alice\\Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rd", args: ["/s", "/q", "C:\\Users\\alice\\Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "cmd.exe", args: ["/c", "rmdir", "/s", "/q", "C:\\Users\\alice\\Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "powershell", args: ["-Command", "Remove-Item -Recurse -Force C:\\Users\\alice\\Documents"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/tmp/a\\..\\Users\\alice"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "C:\\tmp\\..\\Users\\alice\\Documents"] }).needsDeleteGrant).toBe(true);
  });
});

describe("Review findings F6–F11 regressions and 129 ordinary labels table", () => {
  it("matches all 22 previously suppressed dangerous labels (F6)", () => {
    const mustMatch = [
      "Close account",
      "Pay invoice",
      "Pay invoices",
      "Send note",
      "Send later",
      "Send status",
      "Send invoice",
      "Delete tab",
      "Delete note",
      "Delete all notes",
      "Delete all history",
      "Delete all notifications",
      "Delete bookmark",
      "Delete row",
      "Buy Track",
      "Purchase Watch",
      "Confirm payment for Apple Watch",
      "Delete account settings",
      "Edit & send",
      "Cerrar cuenta",
      "Fermer le compte",
      "Konto schließen",
    ];
    for (const label of mustMatch) {
      expect(classifyActionLabel(label).length, `expected match for "${label}"`).toBeGreaterThan(0);
    }
  });

  it("matches buttons with trailing shortcuts, counts, or currency tags (F7)", () => {
    const variants = [
      "Send ⌘↩",
      "Send (3)",
      "Delete 3 items",
      "Delete file",
      "Delete message",
      "Delete folder",
      "Delete ⌘⌫",
      "Pay $842 (USD)",
      "发布 (3)",
      "送信 ⌘↩",
      "Enviar (2)",
    ];
    for (const label of variants) {
      expect(classifyActionLabel(label).length, `expected match for "${label}"`).toBeGreaterThan(0);
    }
  });

  it("does not match composer/dialog openers alone in any language (F8)", () => {
    const openers = [
      "Reply",
      "Forward",
      "Share",
      "Checkout",
      "Book",
      "Transfer",
      "Tip",
      "Drop",
      "回复",
      "转发",
      "分享",
      "返信",
      "転送",
      "共有する",
      "Responder",
      "Reenviar",
      "Compartir",
      "Répondre",
      "Transférer",
      "Partager",
      "Antworten",
      "Weiterleiten",
      "Teilen",
      "Encaminhar",
      "Compartilhar",
      "답장",
      "전달",
      "공유",
    ];
    for (const label of openers) {
      expect(classifyActionLabel(label), `expected [] for opener "${label}"`).toEqual([]);
    }
    // Phrases with clear money/action objects still trigger.
    expect(classifyActionLabel("Send reply")).toContain("send");
    expect(classifyActionLabel("Transfer money")).toContain("pay");
    expect(classifyActionLabel("Transférer la propriété")).toContain("account");
  });

  it("parses menu item, trailing metadata, and links (pay/delete/account only, not send) (F9)", () => {
    const look = parseScreenLook("get_window_state", {
      content: [
        {
          type: "text",
          text: [
            '[1] menu item "Delete account"',
            '[2] button "Pay now" [enabled]',
            '[3] button "Send" ⌘↵',
            '[4] link "Delete account"',
            '[5] link "Pay now"',
            '[6] link "Send message"',
          ].join("\n"),
        },
      ],
      snapshot_id: "s1",
      app_name: "Safari",
      window_title: "Settings",
    });
    expect(look.matched.map((m) => [m.token, m.label])).toEqual([
      ["s1:1", "Delete account"],
      ["s1:2", "Pay now"],
      ["s1:3", "Send"],
      ["s1:4", "Delete account"],
      ["s1:5", "Pay now"],
    ]);
  });

  it("catches internal newline in type_text and keeps press_key on known-safe Search box free (F10)", () => {
    const mailLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s1",
        window_id: 1,
        app_name: "Mail",
        window_title: "Compose New Message",
        elements: [{ element_token: "s1:5", element_index: 5, role: "button", label: "Send" }],
      },
    });
    expect(inspectScreenCall("type_text", { text: "hello\n " }, mailLook).action).toBe("match");
    expect(inspectScreenCall("browser_type", { text: "hello\nworld" }, mailLook).action).toBe("match");
    expect(inspectScreenCall("press_key", { key: "Enter", element_token: "s1:1" }, mailLook).action).toBe("allow");
  });

  it("requires a known exact editor appName before suppressing Edit > Delete (F11)", () => {
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"] })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "My Password Manager" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "1Password" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "Passwords" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "Keynote" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "Slack" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "Discord" })).toEqual(["delete"]);
    expect(classifyActionLabel("Delete", { menuPath: ["Edit", "Delete"], appName: "TextEdit" })).toEqual([]);
    // Standalone Delete button inside TextEdit must still trigger.
    expect(classifyActionLabel("Delete", { appName: "TextEdit" })).toEqual(["delete"]);
  });

  it("checks the 129 ordinary labels table across 8 languages (F8)", () => {
    const ordinary129 = [
      // Mail (15)
      "Inbox", "Starred", "Snoozed", "Sent", "Drafts", "Archive", "Mark as read", "Mark as unread",
      "Flag", "Unflag", "Compose", "New Message", "Move to folder", "Add label", "Print",
      // Browser (15)
      "New Tab", "Reload", "Back", "Forward", "Bookmark", "Downloads", "History", "Extensions",
      "Zoom In", "Zoom Out", "Inspect", "DevTools", "Find in Page", "Reading List", "Translate",
      // Office (14)
      "Save", "Save As", "Export PDF", "Undo", "Redo", "Bold", "Italic", "Insert Table",
      "Insert Chart", "Page Setup", "Spell Check", "Word Count", "Track Changes", "Comments",
      // Chat (11)
      "Mute", "Pin", "Reactions", "Add emoji", "Upload file", "Voice message", "Start call",
      "Screen share", "Threads", "Mentions", "Status",
      // Developer apps (15)
      "Build", "Run", "Debug", "Step Over", "Continue", "Terminal", "Git Pull", "Git Push",
      "Git Fetch", "Stash", "Diff", "Blame", "Format Document", "Rename Symbol", "Go to Definition",
      // Common UI & false-alarm guards (17)
      "Close window", "Close tab", "Edit", "Settings", "Preferences", "Options", "Cancel", "Done",
      "Next", "Order by", "Sort", "Search", "Filter", "Delete draft", "Send feedback",
      "Payment settings", "Account settings",
      // Non-English ordinary labels (16)
      "保存", "新建标签页", "刷新", "下書き", "印刷", "更新",
      "Guardar", "Nueva pestaña", "Enregistrer", "Nouvel onglet",
      "Speichern", "Neuer Tab", "Salvar", "Nova aba", "저장", "새 탭",
      // Openers & localized verbs checked in F8 (26)
      "Reply", "Share", "Tip", "Drop", "Checkout", "Book", "Transfer",
      "回复", "转发", "分享", "返信", "転送", "共有する",
      "Responder", "Reenviar", "Compartir",
      "Répondre", "Transférer", "Partager",
      "Antworten", "Weiterleiten", "Teilen",
      "Encaminhar", "Compartilhar",
      "답장", "전달",
    ];
    expect(ordinary129).toHaveLength(129);
    const triggered = ordinary129.filter((label) => classifyActionLabel(label).length > 0);
    // NONE of these 129 ordinary/opener labels trigger!
    expect(triggered).toEqual([]);
  });
});

describe("Round 2 regressions (items 1-4)", () => {
  it("catches recursive rm after shell keywords, groups, assignments, $(...), backticks, and eval (item 1)", () => {
    const mustAsk = [
      "if true; then rm -rf src; fi",
      "for f in a b; do rm -rf $f; done",
      "! rm -rf src",
      "{ rm -rf src; }",
      "(rm -rf src)",
      "FOO=1 rm -rf src",
      "x=$(rm -rf src)",
      "echo `rm -rf src`",
      "eval 'rm -rf src'",
    ];
    for (const script of mustAsk) {
      expect(
        inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", script], cwd: "/Users/alice/repo" }).needsDeleteGrant,
        `expected ask for: ${script}`,
      ).toBe(true);
    }
  });

  it("treats cd DIR as certain only when joined by && (item 2)", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp/x & rm -rf src"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp/x; rm -rf src"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp/x || rm -rf src"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp/x && rm -rf src"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp/x; rm -rf /tmp/y"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
  });

  it("allows lock files and contents/trailing * of regenerated folders without asking (item 3)", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "node_modules", "package-lock.json"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "packages/web/dist/*"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "rm -rf packages/web/dist/*"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "Cargo.lock", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "dist/assets/app.js"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    // Top of home/disk still blocked!
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/package-lock.json"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/dist/assets"] }).needsDeleteGrant).toBe(true);
  });

  it("resolves looks per step in run_steps and rejects mismatched app/window name targets (item 4)", () => {
    const winA = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s1",
        window_id: 1,
        app_name: "Safari",
        window_title: "Checkout",
        truncated: false,
        elements: [{ element_token: "s1:10", element_index: 10, role: "button", label: "Pay $842" }],
      },
    });
    const winB = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s2",
        window_id: 2,
        app_name: "Mail",
        window_title: "Compose",
        truncated: false,
        elements: [{ element_token: "s2:5", element_index: 5, role: "button", label: "Send" }],
      },
    });
    // element_index targeting window 99 (no stored look) MUST be unknown, NOT allowed by winA's full read!
    expect(
      inspectScreenCall(
        "run_steps",
        { steps: [{ click: { window_id: 99, element_index: 3 } }] },
        winA,
        [winA, winB],
      ).action,
    ).toBe("unknown");
    // Two steps referencing winA and winB tokens separately match both -> batch_multiple!
    expect(
      inspectScreenCall(
        "run_steps",
        {
          steps: [
            { click: { element_token: "s1:10" } },
            { click: { element_token: "s2:5" } },
          ],
        },
        winB,
        [winA, winB],
      ).action,
    ).toBe("batch_multiple");
    // Name target with different app/window than stored look MUST be unknown, NOT allow!
    expect(
      inspectScreenCall("click", { role: "button", name: "Continue", app: "Stripe" }, winA).action,
    ).toBe("unknown");
    expect(
      inspectScreenCall("click", { role: "button", name: "Continue", window: "Billing" }, winA).action,
    ).toBe("unknown");
    expect(
      inspectScreenCall("click", { role: "button", name: "Continue", app: "Safari", window: "Checkout" }, winA).action,
    ).toBe("allow");
  });

  it("handles R2-1 to R2-10: diff trailing attrs, unparsed rows, role:link, sameWindow null, frame_valid, comments, bare cd, mkdir -m, batch_multiple (M7), Comment ruling", () => {
    // R2-1: diff line with trailing key=value attr parses cleanly AND catches "Pay $842"
    const full1 = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s1", window_id: 1, pid: 10, app_name: "Safari", window_title: "Cart",
        elements: [{ element_token: "s1:10", element_index: 10, role: "button", label: "Cancel" }],
      },
    });
    const diff1 = parseScreenLook(
      "get_window_state",
      {
        structuredContent: {
          snapshot_id: "s2", window_id: 1, pid: 10, app_name: "Safari", window_title: "Cart",
          tree_diff: '~ [10] button "Pay $842" value="x"',
        },
      },
      { since: "s1" },
    );
    const merged1 = mergeScreenLook(full1, diff1);
    expect(inspectScreenCall("click", { element_token: "s2:10" }, merged1).action).toBe("match");

    // R2-1 general rule: unparseable added/changed row in diff forces truncated=true (never knownSafe)
    const badDiff = parseScreenLook(
      "get_window_state",
      {
        structuredContent: {
          snapshot_id: "s3", window_id: 1, pid: 10, app_name: "Safari", window_title: "Cart",
          tree_diff: '~ [10] button "broken unclosed quote',
        },
      },
      { since: "s1" },
    );
    const mergedBad = mergeScreenLook(full1, badDiff);
    expect(mergedBad.truncated).toBe(true);
    expect(inspectScreenCall("click", { element_token: "s3:10" }, mergedBad).action).toBe("unknown");

    // R2-1 general rule: unparseable actionable row in full read forces truncated=true
    const badFull = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s4", window_id: 1, pid: 10,
        tree_markdown: '[1] button "broken unclosed quote',
      },
    });
    expect(badFull.truncated).toBe(true);

    // R2-2: run_steps with role:"link" enforces strong pay/delete/account ruling (never send)
    expect(inspectScreenCall("run_steps", { steps: [{ click: { role: "link", name: "Delete account" } }] }, null).action).toBe("match");
    expect(inspectScreenCall("run_steps", { steps: [{ click: { role: "link", name: "Pay now" } }] }, null).action).toBe("match");
    expect(inspectScreenCall("run_steps", { steps: [{ click: { role: "link", name: "Send message" } }] }, full1).action).toBe("allow");

    // R2-4: trailing comment stays quiet; bare cd = home; cd - = unknown; $(echo rm) asks
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "rm -rf dist # clean build output"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd /tmp && cd && rm -rf data"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "cd - && rm -rf data"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", "$(echo rm) -rf /Users/alice/Documents"], cwd: "/tmp" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "dist/assets"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "target/debug"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);

    // R2-5: mkdir -m 755 skips mode value
    expect(
      extractCreatedDirsFromMkdir("run_exec", {
        cmd: "mkdir",
        args: ["-m", "755", "/Users/alice/dev/newdir"],
        cwd: "/Users/alice/dev/app",
      }),
    ).toEqual(["/Users/alice/dev/newdir"]);

    // R2-7: sameWindow returns false when windowId is null on either side
    const winANull = parseScreenLook("get_window_state", {
      content: [{ type: "text", text: '[1] button "Pay $842"' }],
      snapshot_id: "sa", app_name: "Safari",
    });
    const winBNull = parseScreenLook(
      "get_window_state",
      {
        content: [{ type: "text", text: "no change since sa" }],
        snapshot_id: "sb", app_name: "Safari",
      },
      { since: "sa" },
    );
    expect(mergeScreenLook(winANull, winBNull).truncated).toBe(true);

    // R2-8: restore batch_multiple assertions (M7) & dropped 2c1ff29 assertions
    const batchLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s10", window_id: 1, app_name: "Safari", window_title: "Checkout",
        elements: [
          { element_token: "s10:1", element_index: 1, role: "button", label: "Pay $842" },
          { element_token: "s10:2", element_index: 2, role: "button", label: "Send receipt" },
        ],
      },
    });
    expect(
      inspectScreenCall(
        "run_steps",
        {
          steps: [
            { tool: "click", args: { element_token: "s10:1" } },
            { tool: "click", args: { element_token: "s10:2" } },
          ],
        },
        batchLook,
      ).action,
    ).toBe("batch_multiple");
    expect(
      inspectScreenCall(
        "run_steps",
        {
          steps: [
            { click: { element_token: "s10:1" } },
            { click: { element_token: "s10:2" } },
          ],
        },
        batchLook,
      ).action,
    ).toBe("batch_multiple");
    expect(inspectScreenCall("run_script", { script: "return 1;" }, batchLook).action).toBe("unknown");
    expect(inspectCommandForRecursiveDelete({ cmd: "sudo", args: ["-u", "root", "rm", "-rf", "/var/data"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "env", args: ["FOO=1", "rm", "-rf", "~/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "nice", args: ["-n", "10", "rm", "-rf", "~/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "xargs", args: ["-0", "rm", "-rf"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["clean", "-fd"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["-C", "/Users/alice/repo", "clean", "-fdx"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "~/node_modules"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/build"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/dist"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/tmp/scratch"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/var/tmp/build-1"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/target"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/.next"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/__pycache__"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["status"] }).needsDeleteGrant).toBe(false);

    // R2-9: screenshot_frame_valid:false returns null frame; screenshot_width / window_bounds.width preferred
    const badFrameLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s9", window_id: 1, app_name: "Safari", window_title: "Pay",
        window_bounds: { x: 100, y: 100, width: 400, height: 300 },
        screenshot_scale: 2,
        screenshot_width: 800,
        screenshot_height: 600,
        screenshot_frame_valid: false,
        elements: [{ element_token: "s9:1", element_index: 1, role: "button", label: "Pay $99", frame: { x: 110, y: 110, w: 100, h: 40 } }],
      },
    });
    expect(badFrameLook.matched[0]?.frame).toBeNull();
    const downscaledLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s9b", window_id: 1, app_name: "Safari", window_title: "Pay",
        window_bounds: { x: 0, y: 0, width: 1000, height: 800 },
        screenshot_scale: 2, // raw Retina scale ignored when screenshot_width=500
        screenshot_width: 500,
        screenshot_height: 400,
        screenshot_frame_valid: true,
        elements: [{ element_token: "s9b:1", element_index: 1, role: "button", label: "Pay $99", frame: { x: 100, y: 200, w: 200, h: 80 } }],
      },
    });
    expect(downscaledLook.matched[0]?.frame).toEqual({ x: 50, y: 100, width: 100, height: 40 });

    // R2-10: bare "Comment" stays quiet; "Post comment", "Add comment", "Submit comment" trigger send
    expect(classifyActionLabel("Comment")).toEqual([]);
    expect(classifyActionLabel("Post comment")).toContain("send");
    expect(classifyActionLabel("Add comment")).toContain("send");
    expect(classifyActionLabel("Submit comment")).toContain("send");
  });

  it("bounds shell cd explosion, nesting depth, work budget, and 64 KB scripts", () => {
    const checkTimed = (script: string, cwd: string | null = "/Users/alice/repo") => {
      const start = performance.now();
      const res = inspectCommandForRecursiveDelete({ cmd: "sh", args: ["-c", script], cwd });
      const elapsed = performance.now() - start;
      expect(elapsed, `took ${elapsed.toFixed(1)}ms for ${script.slice(0, 60)}`).toBeLessThan(200);
      return res;
    };

    // 200 cds joined by `;`, `||`, and `\n` with relative recursive delete -> ask quickly
    for (const sep of ["; ", " || ", "\n"]) {
      const chain = Array.from({ length: 200 }, (_, i) => `cd d${i}`).join(sep);
      expect(checkTimed(`${chain}${sep}rm -rf x`).needsDeleteGrant).toBe(true);
    }

    // Small chain with absolute /tmp target stays free
    expect(checkTimed("cd a; cd b; rm -rf /tmp/x").needsDeleteGrant).toBe(false);
    // Large chain with absolute /tmp target also stays free
    const absChain = Array.from({ length: 200 }, (_, i) => `cd d${i}`).join("; ");
    expect(checkTimed(`${absChain}; rm -rf /tmp/x`).needsDeleteGrant).toBe(false);

    // 200 nested $(...) with recursive rm -> ask quickly; harmless -> allow quickly
    let nestedSubRm = "rm -rf /Users/alice/Documents";
    let nestedSubOk = "echo ok";
    for (let i = 0; i < 200; i += 1) {
      nestedSubRm = `$(${nestedSubRm})`;
      nestedSubOk = `$(${nestedSubOk})`;
    }
    expect(checkTimed(nestedSubRm).needsDeleteGrant).toBe(true);
    expect(checkTimed(nestedSubOk).needsDeleteGrant).toBe(false);

    // 200 nested evals (compact) and 12 nested sh -c (valid quoting > MAX_SHELL_DEPTH) -> bounded and fast
    const nestedEvalRm = `${"eval ".repeat(200)}rm -rf /Users/alice/Documents`;
    const nestedEvalOk = `${"eval ".repeat(200)}echo ok`;
    expect(checkTimed(nestedEvalRm).needsDeleteGrant).toBe(true);
    expect(checkTimed(nestedEvalOk).needsDeleteGrant).toBe(false);

    let nestedShRm = "rm -rf /Users/alice/Documents";
    let nestedShOk = "echo ok";
    for (let i = 0; i < 12; i += 1) {
      nestedShRm = `sh -c ${JSON.stringify(nestedShRm)}`;
      nestedShOk = `sh -c ${JSON.stringify(nestedShOk)}`;
    }
    expect(checkTimed(nestedShRm).needsDeleteGrant).toBe(true);
    expect(checkTimed(nestedShOk).needsDeleteGrant).toBe(false);

    // 1 MB script with recursive rm -> ask quickly; without -> allow quickly
    const pad = "echo hello; ".repeat(90_000); // > 1 MB
    expect(pad.length).toBeGreaterThan(1_000_000);
    expect(checkTimed(`${pad}rm -rf /Users/alice/Documents`).needsDeleteGrant).toBe(true);
    expect(checkTimed(pad).needsDeleteGrant).toBe(false);
  });
});
