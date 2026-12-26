import { describe, expect, it } from "vitest";
import type { StepKind } from "@tinybots/protocol";
import { classifyActionLabel, type LabelContext } from "../src/ask-first/labels";
import {
  formatStepRefusalMessage,
  inspectScreenCall,
  parseScreenLook,
} from "../src/ask-first/screen-net";
import { inspectCommandForRecursiveDelete } from "../src/ask-first/command-net";

describe("ask-first label word lists (single test table)", () => {
  const mustMatch: Array<[string, StepKind[], LabelContext?]> = [
    // English
    ["Pay now", ["pay"]],
    ["Pay $842", ["pay"]],
    ["Book TB 104 for $842", ["pay"]],
    ["Place order", ["pay"]],
    ["Buy now", ["pay"]],
    ["Confirm purchase", ["pay"]],
    ["Send", ["send"]],
    ["Send email", ["send"]],
    ["Send message", ["send"]],
    ["Publish now", ["send"]],
    ["Send payment", ["pay", "send"]],
    ["Send money", ["pay", "send"]],
    ["Delete forever", ["delete"]],
    ["Empty Trash", ["delete"]],
    ["Move to Trash", ["delete"]],
    ["Delete repository", ["delete"]],
    ["Delete account", ["delete", "account"]],
    ["Change password", ["account"]],
    ["Disable 2FA", ["account"]],
    ["Remove passkey", ["account"]],
    ["Revoke access", ["account"]],
    // Chinese
    ["立即支付", ["pay"]],
    ["确认订单", ["pay"]],
    ["发送邮件", ["send"]],
    ["立即发布", ["send"]],
    ["永久删除", ["delete"]],
    ["清空废纸篓", ["delete"]],
    ["注销账号", ["delete", "account"]],
    ["修改密码", ["account"]],
    ["关闭双重验证", ["account"]],
    // Japanese
    ["今すぐ支払う", ["pay"]],
    ["注文を確定", ["pay"]],
    ["メールを送信", ["send"]],
    ["投稿する", ["send"]],
    ["完全に削除", ["delete"]],
    ["ゴミ箱を空にする", ["delete"]],
    ["アカウントを削除", ["delete", "account"]],
    ["パスワードを変更", ["account"]],
    // Spanish
    ["Pagar ahora", ["pay"]],
    ["Confirmar compra", ["pay"]],
    ["Enviar correo", ["send"]],
    ["Publicar ahora", ["send"]],
    ["Eliminar permanentemente", ["delete"]],
    ["Vaciar papelera", ["delete"]],
    ["Eliminar cuenta", ["delete", "account"]],
    ["Cambiar contraseña", ["account"]],
    // French
    ["Payer maintenant", ["pay"]],
    ["Confirmer la commande", ["pay"]],
    ["Envoyer le message", ["send"]],
    ["Supprimer définitivement", ["delete"]],
    ["Vider la corbeille", ["delete"]],
    ["Supprimer le compte", ["delete", "account"]],
    ["Changer le mot de passe", ["account"]],
    // German
    ["Jetzt bezahlen", ["pay"]],
    ["Bestellung aufgeben", ["pay"]],
    ["Nachricht senden", ["send"]],
    ["Endgültig löschen", ["delete"]],
    ["Papierkorb leeren", ["delete"]],
    ["Konto löschen", ["delete", "account"]],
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

  it("matches all required labels across 8 languages including multi-kind labels", () => {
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

describe("screen-net parsing and inspection", () => {
  it("stores only matched button/menu rows and drops text, values and password fields", () => {
    const look = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s1",
        window_id: 42,
        pid: 100,
        app_name: "Safari",
        window_title: "Checkout",
        elements: [
          {
            element_token: "s1:1",
            element_index: 1,
            role: "AXStaticText",
            label: "Pay now",
            value: "secret card note",
          },
          {
            element_token: "s1:2",
            element_index: 2,
            role: "AXTextField",
            label: "Password",
            value: "hunter2",
            is_password: true,
          },
          {
            element_token: "s1:3",
            element_index: 3,
            role: "AXButton",
            label: "Pay $842",
            value: "never-store-me",
            frame: { x: 100, y: 200, width: 120, height: 40 },
          },
          {
            element_token: "s1:4",
            element_index: 4,
            role: "AXButton",
            label: "Cancel",
            frame: { x: 20, y: 200, width: 60, height: 40 },
          },
        ],
      },
    });
    expect(look.matched).toHaveLength(1);
    expect(look.matched[0]).toEqual({
      token: "s1:3",
      row: 3,
      role: "AXButton",
      label: "Pay $842",
      kinds: ["pay"],
      frame: { x: 100, y: 200, width: 120, height: 40 },
    });
    expect(JSON.stringify(look)).not.toContain("hunter2");
    expect(JSON.stringify(look)).not.toContain("never-store-me");
    expect(JSON.stringify(look)).not.toContain("Cancel");
  });

  it("parses default cua-driver tree_markdown output", () => {
    const look = parseScreenLook("get_window_state", {
      content: [
        {
          type: "text",
          text: [
            '[1] button "Search"',
            '[2] statictext "Pay now or never"',
            '[3] button "Send payment" (enabled)',
            '[4] menuitem "Delete account"',
          ].join("\n"),
        },
      ],
      snapshot_id: "s9",
      app_name: "Chrome",
      window_title: "Billing",
    });
    expect(look.matched.map((item) => [item.token, item.label, item.kinds])).toEqual([
      ["s9:3", "Send payment", ["pay", "send"]],
      ["s9:4", "Delete account", ["delete", "account"]],
    ]);
  });

  it("handles known target, x/y with and without frame, invoke_menu, shortcuts, run_steps and run_script", () => {
    const lookWithFrame = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s1",
        window_id: 1,
        app_name: "Mail",
        window_title: "Compose New Message",
        elements: [
          {
            element_token: "s1:5",
            element_index: 5,
            role: "button",
            label: "Send",
            frame: { x: 50, y: 50, width: 80, height: 30 },
          },
        ],
      },
    });
    expect(inspectScreenCall("click", { element_token: "s1:5" }, lookWithFrame)).toMatchObject({
      action: "match",
      kinds: ["send"],
      label: "Send",
    });
    expect(inspectScreenCall("click", { element_token: "s1:99" }, lookWithFrame)).toEqual({
      action: "allow",
    });
    expect(inspectScreenCall("click", { x: 60, y: 60 }, lookWithFrame)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("click", { x: 500, y: 500 }, lookWithFrame)).toMatchObject({
      action: "unknown",
    });
    expect(
      inspectScreenCall("invoke_menu", { path: ["Edit", "Delete"] }, { ...lookWithFrame, appName: "TextEdit" }),
    ).toEqual({ action: "allow" });
    expect(
      inspectScreenCall("invoke_menu", { path: ["File", "Empty Trash"] }, lookWithFrame),
    ).toMatchObject({ action: "match", kinds: ["delete"] });

    // Enter / cmd+Return only trigger when window/form context matches.
    expect(inspectScreenCall("press_key", { key: "Return" }, lookWithFrame)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    expect(inspectScreenCall("hotkey", { keys: ["cmd", "return"] }, lookWithFrame)).toMatchObject({
      action: "match",
      kinds: ["send"],
    });
    const terminalLook = parseScreenLook("get_window_state", {
      structuredContent: {
        snapshot_id: "s2",
        window_id: 2,
        app_name: "Terminal",
        window_title: "zsh",
        elements: [],
      },
    });
    expect(inspectScreenCall("press_key", { key: "Return" }, terminalLook)).toEqual({
      action: "allow",
    });

    // run_steps: 1 match allowed for grant check; 2 matches refused & told to split.
    expect(
      inspectScreenCall(
        "run_steps",
        {
          steps: [
            { tool: "click", element_token: "s1:99" },
            { tool: "click", element_token: "s1:5" },
          ],
        },
        lookWithFrame,
      ),
    ).toMatchObject({ action: "match", kinds: ["send"] });
    const batchTwo = inspectScreenCall(
      "run_steps",
      {
        steps: [
          { tool: "click", element_token: "s1:5" },
          { tool: "invoke_menu", path: ["File", "Empty Trash"] },
        ],
      },
      lookWithFrame,
    );
    expect(batchTwo.action).toBe("batch_multiple");
    expect(
      formatStepRefusalMessage({
        label: "Send, File > Empty Trash",
        kinds: ["send", "delete"],
        machineName: "Mac",
        refusalCount: 1,
        splitBatch: true,
      }),
    ).toMatch(/split/i);

    // run_script is a known gap (unknown).
    expect(inspectScreenCall("run_script", { script: "return 1;" }, lookWithFrame)).toMatchObject({
      action: "unknown",
    });

    // Repeat refusal loop guard.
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

describe("command-net recursive delete checks", () => {
  it("flags dangerous recursive deletes and wrappers", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/Documents"] })).toEqual({
      needsDeleteGrant: true,
      target: "rm -r /Users/alice/Documents",
    });
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-r", "-f", "~/Photos"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["--recursive", "data"], cwd: "/Users/alice" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "find", args: ["/Users/alice/work", "-name", "*.log", "-delete"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "sudo", args: ["-u", "root", "rm", "-rf", "/var/data"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "env", args: ["FOO=1", "rm", "-rf", "~/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "nice", args: ["-n", "10", "rm", "-rf", "~/docs"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "xargs", args: ["-0", "rm", "-rf"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["clean", "-fd"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["-C", "/Users/alice/repo", "clean", "-fdx"] }).needsDeleteGrant).toBe(true);
    // Paths with .. or known symlinks must ask.
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/tmp/work/../etc"] }).needsDeleteGrant).toBe(true);
    expect(
      inspectCommandForRecursiveDelete(
        { cmd: "rm", args: ["-rf", "/Users/alice/repo/link-dir"] },
        { knownSymlinks: ["/Users/alice/repo/link-dir"] },
      ).needsDeleteGrant,
    ).toBe(true);
    // Top-level regenerated dirs must ask.
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "~/node_modules"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/build"] }).needsDeleteGrant).toBe(true);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/dist"] }).needsDeleteGrant).toBe(true);
  });

  it("allows temp dirs, run-created dirs, safe regenerated dirs, and ordinary commands", () => {
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/tmp/scratch"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/var/tmp/build-1"] }).needsDeleteGrant).toBe(false);
    expect(
      inspectCommandForRecursiveDelete(
        { cmd: "rm", args: ["-rf", "/Users/alice/new-dir"] },
        { runCreatedDirs: ["/Users/alice/new-dir"] },
      ).needsDeleteGrant,
    ).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "~/src/app/node_modules"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/target"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/.next"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["-rf", "/Users/alice/repo/__pycache__"] }).needsDeleteGrant).toBe(false);
    // Ordinary commands.
    expect(inspectCommandForRecursiveDelete({ cmd: "ls", args: ["-la", "/Users/alice"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "rm", args: ["/Users/alice/one-file.txt"] }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["clean", "-n", "-fd"], cwd: "/Users/alice/repo" }).needsDeleteGrant).toBe(false);
    expect(inspectCommandForRecursiveDelete({ cmd: "git", args: ["status"] }).needsDeleteGrant).toBe(false);
  });
});
