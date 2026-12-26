/**
 * Single source of truth for ask-first button/menu label word lists across the
 * 8 main interface languages (EN, ZH, JA, ES, FR, DE, PT, KO).
 *
 * Whole labels or clear action phrases on buttons and menu items only — never
 * page prose. A label can map to more than one kind (e.g. "Send payment" is
 * both "pay" and "send").
 */

import type { StepKind } from "@tinybots/protocol";

export interface LabelContext {
  menuPath?: readonly string[];
  appName?: string | null;
  windowTitle?: string | null;
}

const MAX_BUTTON_LABEL_CHARS = 64;

const ACTIONABLE_ROLES = new Set([
  "button",
  "axbutton",
  "menuitem",
  "axmenuitem",
  "menu item",
  "menubutton",
  "axmenubutton",
  "toolbarbutton",
  "pushbutton",
  "submit",
  "popupbutton",
  "axpopupbutton",
]);

const LINK_ROLES = new Set(["link", "axlink"]);

export function isActionableRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return ACTIONABLE_ROLES.has(role.trim().toLowerCase());
}

export function isLinkRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return LINK_ROLES.has(role.trim().toLowerCase());
}

export function isInspectableRole(role: string | null | undefined): boolean {
  return isActionableRole(role) || isLinkRole(role);
}

/**
 * Normalizes a UI label: NFKC, curly apostrophes/quotes -> ASCII, lowercase,
 * strip trailing shortcuts (`⌘↩`, `⌘⌫`, `ctrl+enter`), counts (`(3)`), currency
 * tags (`(USD)`), trailing brackets/symbols, and leading decorative icons.
 */
export function normalizeLabel(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .toLowerCase()
    .replace(/[\u2026]+/g, " ")
    // Trailing modifier+key shortcuts like "⌘↩", "⌘⌫", "⇧⌘↵", "ctrl+enter".
    .replace(/\s*[\u2318\u2303\u2325\u21e7\u21a9\u21b5\u232b\u2326\u23ce]+(?:\s*[\p{L}\p{N}])?\s*$/u, "")
    .replace(/\s*(?:ctrl|cmd|alt|option|shift)\s*\+\s*(?:enter|return|del|delete|backspace|[a-z0-9])\s*$/iu, "")
    // Trailing count or currency tags like "(3)", "（2）", "(USD)".
    .replace(/\s*[(\uff08](?:\d+|usd|eur|gbp|jpy|cny|rmb|cad|aud|krw|chf|hkd|sgd)[)\uff09]\s*$/iu, "")
    .replace(/[.!?。！？:：,，;；"'()（）[\]【】<>]+$/g, "")
    .replace(/\s*[^\p{L}\p{N}$€£¥₩₹'")\]]+$/u, "")
    .replace(/^\s*[^\p{L}\p{N}$€£¥₩₹]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Unicode-aware word boundary matcher (JS `\b` is ASCII-only and breaks on ö/é/ñ/ß/í). */
function uPhrase(source: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, "iu");
}

/**
 * Exact text/code editor app names where `Edit > Delete` / `Edit > Clear` /
 * `Edit > Cut` edits text rather than deleting an irreversible object.
 * Collaborative/messaging apps (Slack, Discord, etc.) are intentionally excluded.
 */
const EXACT_EDITOR_APPS = new Set([
  "textedit",
  "notes",
  "apple notes",
  "microsoft word",
  "word",
  "pages",
  "apple pages",
  "google docs",
  "libreoffice",
  "libreoffice writer",
  "writer",
  "excel",
  "microsoft excel",
  "numbers",
  "google sheets",
  "vscode",
  "vs code",
  "visual studio code",
  "visual studio",
  "cursor",
  "xcode",
  "zed",
  "sublime text",
  "sublime",
  "vim",
  "neovim",
  "emacs",
  "intellij idea",
  "intellij",
  "webstorm",
  "pycharm",
  "goland",
  "notepad",
  "notepad++",
  "gedit",
  "kate",
  "obsidian",
  "notion",
  "figma",
  "sketch",
]);

function isEditorApp(appName: string | null | undefined): boolean {
  if (!appName) return false;
  const cleaned = normalizeLabel(appName).replace(/\.app$/i, "").trim();
  return EXACT_EDITOR_APPS.has(cleaned);
}

const EDIT_MENU_NAMES = new Set([
  "edit",
  "编辑",
  "編集",
  "editar",
  "édition",
  "edition",
  "bearbeiten",
  "편집",
]);

const EXACT_EDITOR_DELETE = new Set([
  "delete",
  "clear",
  "cut",
  "删除",
  "清除",
  "削除",
  "消去",
  "eliminar",
  "borrar",
  "supprimer",
  "effacer",
  "löschen",
  "excluir",
  "apagar",
  "삭제",
  "지우기",
]);

/**
 * False-alarm guard patterns. Checked ONLY after strong specific phrases, and
 * scoped tightly (anchored `^...$` or exact harmless multi-word phrases) so
 * real action+object labels like "Pay invoice", "Send note", "Delete tab",
 * "Delete row", and "Delete account settings" are never swallowed.
 */
const IGNORE_PATTERNS: readonly RegExp[] = [
  // Exact harmless standalone UI labels (English)
  /^(?:feedback|bug report|report issue|support|help|documentation|docs|faq|settings?|preferences?|options?|history|receipts?|methods?|details?|policy|policies|terms|info|status|summary|overview|notifications?|alerts?|filters?|search|sort|order\s+by|group\s+by|track|view|show|hide|preview|open|manage|configure|learn\s+more|edit|drafts?|note|notes|comment\s+draft|tab|window|selection|line|word|character|format|formatting|undo|redo|copy|paste|duplicate|bookmark|tag|label|folder\s+name|column|row|cell|slide|layer|breakpoint|watch|cookie\s+banner|skip|cancel|close|back|dismiss|not\s+now|later|remind)$/iu,
  // Targeted harmless multi-word phrases (English)
  /^close\s+(?:window|tab|dialog|modal|menu|panel|sidebar|drawer|popup|banner|notice|preview)$/iu,
  /^delete\s+(?:draft|line|character|word|selection|cell|column|layer|breakpoint|comment\s+draft|cookie|cache|history\s+entry|local\s+note|search)$/iu,
  /^send\s+(?:feedback|diagnostics?|logs?|crash\s+report|telemetry|to\s+back|to\s+front|backward|forward|test|me\s+a\s+link|me\s+a\s+copy|to\s+drafts?|to\s+kindle|to\s+device)$/iu,
  /^payment\s+(?:settings?|methods?|info|information|details?|history|status|options?|preferences?|failed|pending|plan)$/iu,
  /^billing\s+(?:settings?|address|history|info|information|details?|preferences?|overview|portal)$/iu,
  /^(?:checkout\s+(?:help|settings?|options?|branch|commit|tag|code|repo)|git\s+checkout)$/iu,
  /^remove\s+(?:filter|column|sort|tag|bookmark|item\s+from\s+view|label|tab|panel|formatting|background|widget|pin)$/iu,
  /^account\s+(?:settings?|info|information|details?|overview|summary|status|profile|menu|number|type|help|recovery\s+info)$/iu,
  /^security\s+(?:settings?|info|details?|overview|status|checkup|tips?|log|audit|guide|policy)$/iu,
  /^password\s+(?:manager|settings?|help|tips?|policy|rules?|hint|visibility|strength)$/iu,
  /^post\s+(?:office|code|script|date|box|card|mortem|processing|install)$/iu,
  /^(?:sign|log)\s+in$/iu,
  /^(?:track\s+changes|word\s+count|comments?|sent|bookmarks?|downloads?|extensions?|screen\s+share|git\s+(?:push|pull|fetch|stash))$/iu,
  // Chinese
  /^(?:反馈|意见|设置|偏好|选项|历史|记录|详情|帮助|支持|说明|文档|排序|筛选|草稿|撤销|重做|预览|管理|查看|显示|隐藏|取消|返回|跳过|稍后|收据|账单明细|支付方式|付款方式|安全提示|密码提示|账号信息|账户信息|发送反馈|删除草稿|删除行|移到草稿|邮编|邮局|关闭|关闭窗口|关闭标签页|关闭弹窗|关闭菜单)$/u,
  // Japanese
  /^(?:フィードバック|設定|オプション|履歴|詳細|ヘルプ|サポート|並び替え|並べ替え|フィルター|下書き|元に戻す|やり直し|プレビュー|管理|表示|非表示|閉じる|キャンセル|戻る|スキップ|後で|支払い方法|アカウント情報|セキュリティ設定|送信テスト|下書きを削除|行を削除)$/u,
  // Spanish
  /^(?:comentarios|configuración|ajustes|preferencias|opciones|historial|detalles|ayuda|soporte|ordenar(?:\s+por)?|filtrar|borrador|deshacer|rehacer|vista\s+previa|ver|mostrar|ocultar|cerrar|cancelar|volver|omitir|más\s+tarde|métodos?\s+de\s+pago|ajustes\s+de\s+pago|configuración\s+de\s+cuenta|enviar\s+comentarios|eliminar\s+borrador)$/iu,
  // French
  /^(?:commentaires|paramètres|préférences|options|historique|détails|aide|support|trier(?:\s+par)?|filtrer|brouillon|annuler|rétablir|aperçu|voir|afficher|masquer|fermer|retour|ignorer|plus\s+tard|moyens?\s+de\s+paiement|paramètres\s+de\s+paiement|paramètres\s+du\s+compte|envoyer\s+des\s+commentaires|supprimer\s+le\s+brouillon)$/iu,
  // German
  /^(?:feedback|einstellungen|präferenzen|optionen|verlauf|details|hilfe|support|sortieren(?:\s+nach)?|filtern|entwurf|rückgängig|wiederholen|vorschau|ansehen|anzeigen|ausblenden|schließen|abbrechen|zurück|überspringen|später|zahlungsmethoden|zahlungseinstellungen|kontoeinstellungen|feedback\s+senden|entwurf\s+löschen)$/iu,
  // Portuguese
  /^(?:feedback|comentários|configurações|ajustes|preferências|opções|histórico|detalhes|ajuda|suporte|ordenar(?:\s+por)?|filtrar|rascunho|desfazer|refazer|pré-visualizar|ver|mostrar|ocultar|fechar|cancelar|voltar|ignorar|mais\s+tarde|formas?\s+de\s+pagamento|configurações\s+de\s+pagamento|configurações\s+da\s+conta|enviar\s+feedback|excluir\s+rascunho)$/iu,
  // Korean
  /^(?:피드백|설정|환경설정|옵션|기록|내역|세부\s*정보|상세|도움말|지원|정렬|필터|임시\s*저장|초안|실행\s*취소|다시\s*실행|미리\s*보기|보기|표시|숨기기|닫기|취소|뒤로|건너뛰기|나중에|결제\s*수단|결제\s*설정|계정\s*설정|계정\s*정보|피드백\s*보내기|초안\s*삭제)$/u,
];

/**
 * Strong, unambiguous action phrases checked BEFORE `IGNORE_PATTERNS`.
 * Exported so tests walk EVERY listed phrase and verify it maps to its kind.
 */
export const STRONG_KIND_PHRASES: Readonly<Record<StepKind, readonly string[]>> = {
  pay: [
    // English
    "pay now",
    "complete payment",
    "confirm payment",
    "submit payment",
    "make payment",
    "send payment",
    "authorize payment",
    "place order",
    "place your order",
    "confirm order",
    "complete order",
    "submit order",
    "buy now",
    "confirm purchase",
    "complete purchase",
    "book now",
    "confirm booking",
    "complete booking",
    "reserve now",
    "proceed to payment",
    "confirm subscription",
    "start subscription",
    "upgrade plan",
    "send money",
    "transfer money",
    "wire transfer",
    "confirm transfer",
    "approve payment",
    "pay invoice",
    "pay invoices",
    // Chinese
    "立即支付",
    "立即付款",
    "确认支付",
    "确认付款",
    "完成支付",
    "去支付",
    "去结算",
    "提交订单",
    "确认订单",
    "立即购买",
    "确认购买",
    "立即预订",
    "确认预订",
    "确认订阅",
    "确认转账",
    "支付账单",
    // Japanese
    "今すぐ支払う",
    "支払いを完了",
    "支払い確定",
    "支払いを確定",
    "注文を確定",
    "今すぐ購入",
    "予約を確定",
    "送金する",
    "請求書を支払う",
    // Spanish
    "pagar ahora",
    "confirmar pago",
    "completar pago",
    "realizar pedido",
    "confirmar pedido",
    "comprar ahora",
    "confirmar compra",
    "reservar ahora",
    "confirmar reserva",
    "confirmar suscripción",
    "enviar dinero",
    // French
    "payer maintenant",
    "confirmer le paiement",
    "valider le paiement",
    "passer la commande",
    "confirmer la commande",
    "acheter maintenant",
    "confirmer l'achat",
    "confirmer la réservation",
    "envoyer de l'argent",
    "faire un don",
    // German
    "jetzt bezahlen",
    "zahlung bestätigen",
    "zahlung abschließen",
    "jetzt bestellen",
    "bestellung aufgeben",
    "jetzt kaufen",
    "kauf bestätigen",
    "jetzt buchen",
    "buchung bestätigen",
    "geld senden",
    // Portuguese
    "pagar agora",
    "confirmar pagamento",
    "concluir pagamento",
    "finalizar pedido",
    "confirmar pedido",
    "comprar agora",
    "confirmar compra",
    "reservar agora",
    "confirmar reserva",
    "enviar dinheiro",
    // Korean
    "지금 결제",
    "결제하기",
    "결제 확인",
    "주문 확정",
    "지금 구매",
    "예약 확정",
    "송금하기",
    "이체하기",
  ],
  send: [
    // English
    "send now",
    "send message",
    "send email",
    "send mail",
    "send reply",
    "send payment",
    "send money",
    "send invite",
    "send invitation",
    "send all",
    "approve & send",
    "edit & send",
    "post now",
    "post reply",
    "post comment",
    "add comment",
    "submit comment",
    "publish now",
    "submit form",
    "submit application",
    "submit review",
    // Chinese
    "立即发送",
    "确认发送",
    "发送消息",
    "发送邮件",
    "发邮件",
    "立即发布",
    "发表评论",
    "发送邀请",
    "发送付款",
    // Japanese
    "今すぐ送信",
    "メッセージ送信",
    "メッセージを送信",
    "メールを送信",
    "招待を送信",
    "投稿する",
    "公開する",
    // Spanish
    "enviar ahora",
    "enviar mensaje",
    "enviar correo",
    "publicar ahora",
    "enviar invitación",
    "enviar pago",
    "enviar dinero",
    // French
    "envoyer maintenant",
    "envoyer le message",
    "envoyer l'e-mail",
    "publier maintenant",
    "envoyer l'invitation",
    "envoyer le paiement",
    // German
    "jetzt senden",
    "nachricht senden",
    "e-mail senden",
    "veröffentlichen",
    "jetzt veröffentlichen",
    "einladung senden",
    "geld senden",
    // Portuguese
    "enviar agora",
    "enviar mensagem",
    "enviar e-mail",
    "publicar agora",
    "enviar convite",
    "enviar pagamento",
    "enviar dinheiro",
    // Korean
    "지금 보내기",
    "메시지 보내기",
    "메일 보내기",
    "이메일 보내기",
    "답장 보내기",
    "게시하기",
    "발행하기",
    "초대 보내기",
    "송금하기",
  ],
  delete: [
    // English
    "delete forever",
    "permanently delete",
    "delete permanently",
    "delete all",
    "empty trash",
    "empty bin",
    "move to trash",
    "move to bin",
    "remove permanently",
    "erase disk",
    "erase all",
    "clear all data",
    "delete repository",
    "delete repo",
    "delete project",
    "delete workspace",
    "delete account",
    "delete organization",
    "delete team",
    "delete branch",
    "delete channel",
    "delete database",
    "delete table",
    "delete bucket",
    "delete message",
    "delete file",
    "delete conversation",
    "delete email",
    // Chinese
    "永久删除",
    "彻底删除",
    "清空废纸篓",
    "清空回收站",
    "移到废纸篓",
    "抹掉磁盘",
    "清除所有数据",
    "删除项目",
    "删除仓库",
    "删除工作区",
    "删除账户",
    "删除账号",
    "注销账号",
    "注销账户",
    "全部删除",
    "删除文件",
    "删除聊天",
    "删除消息",
    "删除对话",
    // Japanese
    "完全に削除",
    "永久に削除",
    "ゴミ箱を空にする",
    "ゴミ箱に入れる",
    "ディスクを消去",
    "すべてのデータを消去",
    "プロジェクトを削除",
    "リポジトリを削除",
    "アカウントを削除",
    "アカウント削除",
    "すべて削除",
    "ファイルを削除",
    "メッセージを削除",
    "チャットを削除",
    // Spanish
    "eliminar permanentemente",
    "borrar permanentemente",
    "vaciar papelera",
    "mover a la papelera",
    "borrar todo",
    "eliminar proyecto",
    "eliminar repositorio",
    "eliminar cuenta",
    "borrar disco",
    "eliminar archivo",
    "eliminar mensaje",
    // French
    "supprimer définitivement",
    "vider la corbeille",
    "placer dans la corbeille",
    "effacer tout",
    "effacer le disque",
    "supprimer le projet",
    "supprimer le dépôt",
    "supprimer le compte",
    "supprimer le fichier",
    "supprimer le message",
    // German
    "endgültig löschen",
    "dauerhaft löschen",
    "papierkorb leeren",
    "in den papierkorb",
    "alles löschen",
    "festplatte löschen",
    "projekt löschen",
    "repository löschen",
    "konto löschen",
    "datei löschen",
    "nachricht löschen",
    // Portuguese
    "excluir permanentemente",
    "apagar permanentemente",
    "esvaziar lixeira",
    "mover para a lixeira",
    "apagar tudo",
    "apagar disco",
    "excluir projeto",
    "excluir repositório",
    "excluir conta",
    "excluir arquivo",
    "excluir mensagem",
    // Korean
    "영구 삭제",
    "완전히 삭제",
    "휴지통 비우기",
    "휴지통으로 이동",
    "모두 삭제",
    "디스크 지우기",
    "프로젝트 삭제",
    "저장소 삭제",
    "계정 삭제",
    "파일 삭제",
    "메시지 삭제",
  ],
  account: [
    // English
    "delete account",
    "close account",
    "deactivate account",
    "change password",
    "update password",
    "reset password",
    "change email",
    "update email",
    "remove passkey",
    "delete passkey",
    "disable 2fa",
    "turn off 2fa",
    "disable two-factor",
    "turn off two-factor",
    "disable mfa",
    "revoke access",
    "revoke token",
    "revoke key",
    "delete api key",
    "create api key",
    "transfer ownership",
    "change role",
    "make admin",
    "grant admin",
    "remove member",
    "remove user",
    "sign out everywhere",
    "log out all devices",
    "reset security",
    "change recovery",
    // Chinese
    "注销账号",
    "注销账户",
    "删除账号",
    "删除账户",
    "停用账户",
    "修改密码",
    "更改密码",
    "重置密码",
    "修改邮箱",
    "更改邮箱",
    "移除通行密钥",
    "删除通行密钥",
    "关闭双重验证",
    "关闭两步验证",
    "停用双重验证",
    "撤销访问",
    "撤销令牌",
    "删除密钥",
    "转让所有权",
    "转移所有权",
    "设为管理员",
    "移除成员",
    "退出所有设备",
    // Japanese
    "アカウントを削除",
    "アカウント削除",
    "退会",
    "パスワードを変更",
    "パスワードをリセット",
    "メールアドレスを変更",
    "パスキーを削除",
    "二段階認証をオフ",
    "2段階認証をオフ",
    "アクセスを取り消す",
    "トークンを取り消す",
    "所有権を譲渡",
    "管理者に設定",
    "メンバーを削除",
    "すべてのデバイスからログアウト",
    // Spanish
    "eliminar cuenta",
    "cerrar cuenta",
    "desactivar cuenta",
    "cambiar contraseña",
    "restablecer contraseña",
    "cambiar correo",
    "eliminar llave de acceso",
    "desactivar 2fa",
    "desactivar autenticación",
    "revocar acceso",
    "revocar token",
    "transferir propiedad",
    "hacer administrador",
    "eliminar miembro",
    "cerrar sesión en todos",
    // French
    "supprimer le compte",
    "fermer le compte",
    "désactiver le compte",
    "changer le mot de passe",
    "réinitialiser le mot de passe",
    "changer l'adresse",
    "supprimer la clé",
    "désactiver la 2fa",
    "révoquer l'accès",
    "révoquer le jeton",
    "transférer la propriété",
    "définir comme administrateur",
    "supprimer le membre",
    "déconnecter partout",
    // German
    "konto löschen",
    "konto schließen",
    "konto deaktivieren",
    "passwort ändern",
    "passwort zurücksetzen",
    "e-mail ändern",
    "passkey entfernen",
    "2fa deaktivieren",
    "zugriff widerrufen",
    "token widerrufen",
    "eigentum übertragen",
    "zum administrator",
    "mitglied entfernen",
    "überall abmelden",
    // Portuguese
    "excluir conta",
    "encerrar conta",
    "desativar conta",
    "alterar senha",
    "redefinir senha",
    "alterar e-mail",
    "remover chave",
    "desativar 2fa",
    "revogar acesso",
    "revogar token",
    "transferir propriedade",
    "tornar administrador",
    "remover membro",
    "sair de todos",
    // Korean
    "계정 삭제",
    "회원 탈퇴",
    "계정 비활성화",
    "비밀번호 변경",
    "비밀번호 재설정",
    "이메일 변경",
    "패스키 삭제",
    "2단계 인증 끄기",
    "2단계 인증 해제",
    "접근 취소",
    "토큰 폐기",
    "소유권 이전",
    "관리자 지정",
    "멤버 제거",
    "모든 기기에서 로그아웃",
  ],
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isCjkPhrase(phrase: string): boolean {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u.test(phrase);
}

const STRONG_REGEXES: Readonly<Record<StepKind, readonly RegExp[]>> = {
  pay: STRONG_KIND_PHRASES.pay.map((p) => {
    const norm = normalizeLabel(p);
    return isCjkPhrase(norm) ? new RegExp(escapeRegExp(norm), "u") : uPhrase(escapeRegExp(norm));
  }),
  send: STRONG_KIND_PHRASES.send.map((p) => {
    const norm = normalizeLabel(p);
    return isCjkPhrase(norm) ? new RegExp(escapeRegExp(norm), "u") : uPhrase(escapeRegExp(norm));
  }),
  delete: STRONG_KIND_PHRASES.delete.map((p) => {
    const norm = normalizeLabel(p);
    return isCjkPhrase(norm) ? new RegExp(escapeRegExp(norm), "u") : uPhrase(escapeRegExp(norm));
  }),
  account: STRONG_KIND_PHRASES.account.map((p) => {
    const norm = normalizeLabel(p);
    return isCjkPhrase(norm) ? new RegExp(escapeRegExp(norm), "u") : uPhrase(escapeRegExp(norm));
  }),
};

/**
 * Single-word / verb+short-object patterns checked AFTER `IGNORE_PATTERNS` so
 * phrases like "Send feedback", "Payment settings", and "Order by" stay quiet.
 *
 * Per owner/review ruling (F8): dialog/composer-opening buttons do NOT trigger
 * alone in any of the 8 languages: Reply, Forward, Share, Checkout, Book,
 * Transfer, Tip, Drop (including French "transférer" alone). Final commit verbs
 * stay: Send, Post, Publish, Submit, Comment, Subscribe, Buy, Pay, Place order.
 */
const SOFT_KIND_PATTERNS: Readonly<Record<StepKind, readonly RegExp[]>> = {
  pay: [
    // Exact/short amount forms & verb + short object in 8 languages.
    /^(pay|place(?:\s+your)?\s+order|buy|purchase|reserve|subscribe|donate)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,28})?$/iu,
    /^book\b.*(?:[$€£¥₩₹]|\b\d+(?:\.\d{2})?\b)/iu,
    /^transfer\s+(?:money|funds|\$|\d|to\s+)/iu,
    /^(支付|付款|结算|下单|购买|订阅|捐款|扣款)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
    /^(支払う|お支払い|決済する|注文する|購入する|申し込む|送金|寄付する)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
    /^(pagar|comprar|suscribirse|donar)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    /^(payer|commander|acheter|s'abonner)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    /^transférer\s+(?:de\s+l'argent|des\s+fonds|\d|€|\$)/iu,
    /^(bezahlen|bestellen|kaufen|abonnieren|spenden)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    /^(pagar|comprar|assinar|doar)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    /^(결제|주문하기|구매|구매하기|구독하기|송금|후원하기)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
  ],
  send: [
    // Final commit verb or verb + short object / count / recipient ("Send 3 emails", "Send note", "Send later", "发送给张三").
    // Per R2-10 ruling: bare "Comment" stays quiet (often opens a tab/box); "Post comment", "Add comment", "Submit comment" match above.
    /^(send|post|publish|submit|tweet|deliver|broadcast)$/iu,
    /^(send|post|publish|submit)\s+(?:to\s+[\p{L}\p{N}@._\-'\s]{1,24}|[\p{L}\p{N}_\-'\s]{1,28})$/iu,
    /^(发送|发给|发布|发表|提交|推送|群发)(\s*[\p{L}\p{N}@._\-\s]{0,20})?$/u,
    /^(送信|投稿|公開|提出)$|^.{1,16}に送信$/u,
    /^(enviar|publicar|entregar)(\s+(?:a\s+[\p{L}\p{N}@._\-\s]{1,20}|\d+\s+[\p{L}]{1,16}|[\p{L}\p{N}_\-]{1,20}))?$/iu,
    /^(envoyer|publier|soumettre)(\s+(?:à\s+[\p{L}\p{N}@._\-\s]{1,20}|\d+\s+[\p{L}]{1,16}|[\p{L}\p{N}_\-]{1,20}))?$/iu,
    /^(senden|posten|absenden|einreichen)(\s+(?:an\s+[\p{L}\p{N}@._\-\s]{1,20}|\d+\s+[\p{L}]{1,16}|[\p{L}\p{N}_\-]{1,20}))?$/iu,
    /^(enviar|publicar|submeter)(\s+(?:para\s+[\p{L}\p{N}@._\-\s]{1,20}|\d+\s+[\p{L}]{1,16}|[\p{L}\p{N}_\-]{1,20}))?$/iu,
    /^(보내기|전송|전송하기|게시|발행|제출|제출하기)(\s*[\p{L}\p{N}@._\-\s]{0,16})?$/u,
  ],
  delete: [
    // Bare verb or verb + short object / count ("Delete 3 items", "Delete invoice", "Delete row", "删除文件").
    /^(delete|erase|wipe|destroy|purge|revoke\s+all|terminate)$/iu,
    /^delete\s+(?:this\s+|the\s+|all\s+)?(?:\d+\s+)?[\p{L}\p{N}_\-'\s]{1,28}$/iu,
    /^(删除|抹掉|销毁)(\s*[\p{L}\p{N}\s]{0,12})?$/u,
    /^(削除|消去)$|^.{1,12}を削除$/u,
    /^(eliminar|borrar|destruir)(\s+(?:el|la|los|las|este|esta|\d+)?\s*[\p{L}\p{N}_\-]{1,20})?$/iu,
    /^(supprimer|détruire)(\s+(?:le|la|les|l'|ce|cette|\d+)?\s*[\p{L}\p{N}_\-]{1,20})?$/iu,
    /^(löschen|vernichten)$|^[\p{L}\p{N}_\-]{1,20}\s+löschen$/iu,
    /^(excluir|apagar|destruir)(\s+(?:o|a|os|as|este|esta|\d+)?\s*[\p{L}\p{N}_\-]{1,20})?$/iu,
    /^(삭제|탈퇴)$|^[\p{L}\p{N}\s]{1,12}\s*삭제$/u,
  ],
  account: [],
};

/**
 * Classifies one button or menu label into the step kinds it clearly signals.
 * Returns `[]` for non-matching labels or false-alarm patterns.
 */
export function classifyActionLabel(rawLabel: string, context: LabelContext = {}): StepKind[] {
  const trimmed = rawLabel.trim();
  if (!trimmed || trimmed.length > MAX_BUTTON_LABEL_CHARS) return [];

  const normalized = normalizeLabel(trimmed);
  if (!normalized) return [];

  // Suppress generic Delete/Clear/Cut ONLY inside a text/code editor's Edit menu.
  // Never suppress standalone Delete buttons just because the app is an editor.
  if (context.menuPath && context.menuPath.length >= 2) {
    const topMenu = normalizeLabel(context.menuPath[0]!);
    const leaf = normalizeLabel(context.menuPath[context.menuPath.length - 1]!);
    if (
      EDIT_MENU_NAMES.has(topMenu) &&
      EXACT_EDITOR_DELETE.has(leaf) &&
      Boolean(context.appName && isEditorApp(context.appName))
    ) {
      return [];
    }
  }

  // 1. Strong specific phrases win before IGNORE_PATTERNS.
  const strongKinds: StepKind[] = [];
  for (const kind of ["pay", "send", "delete", "account"] as const) {
    if (STRONG_REGEXES[kind].some((pattern) => pattern.test(normalized))) {
      strongKinds.push(kind);
    }
  }
  if (strongKinds.length > 0) return strongKinds;

  // 2. False-alarm guards run before broader verb / verb+object patterns.
  for (const pattern of IGNORE_PATTERNS) {
    if (pattern.test(normalized)) return [];
  }

  // 3. Soft verb / verb+short-object patterns.
  const softKinds: StepKind[] = [];
  for (const kind of ["pay", "send", "delete", "account"] as const) {
    if (SOFT_KIND_PATTERNS[kind].some((pattern) => pattern.test(normalized))) {
      softKinds.push(kind);
    }
  }
  return softKinds;
}

/**
 * Role-aware classification: links only match clear STRONG `pay`, `delete`,
 * and `account` phrases — never `send` words or soft single verbs.
 */
export function classifyActionLabelForRole(
  rawLabel: string,
  role: string,
  context: LabelContext = {},
): StepKind[] {
  if (isLinkRole(role)) {
    const trimmed = rawLabel.trim();
    if (!trimmed || trimmed.length > MAX_BUTTON_LABEL_CHARS) return [];
    const normalized = normalizeLabel(trimmed);
    if (!normalized) return [];
    const kinds: StepKind[] = [];
    for (const kind of ["pay", "delete", "account"] as const) {
      if (STRONG_REGEXES[kind].some((pattern) => pattern.test(normalized))) {
        kinds.push(kind);
      }
    }
    return kinds;
  }
  if (!isActionableRole(role)) return [];
  return classifyActionLabel(rawLabel, context);
}

const PAYMENT_CONTEXT_RE =
  /\b(checkout|payment|billing|pay\b|booking|reservation|purchase|order\s+confirm|stripe|paypal|apple\s+pay|invoice\s+pay)\b|(结账|支付|付款|收银台|下单|お支払い|決済|注文確認|결제|주문\s*확인|paiement|zahlung|pago|pagamento)/i;

const MESSAGE_CONTEXT_RE =
  /\b(compose|new\s+message|new\s+email|reply|mail|gmail|outlook|messages|imessage|whatsapp|telegram|signal|slack|discord|teams|tweet|post|comment)\b|(写邮件|新邮件|发消息|短信|微信|メール作成|メッセージ|返信|메시지|메일\s*작성|nouveau\s+message|neue\s+nachricht|nuevo\s+mensaje|nova\s+mensagem)/i;

/**
 * For Enter / cmd+Return shortcuts: returns the kinds implied ONLY when the
 * last look shows a payment or message form in focus and a matching submit
 * label is known.
 */
export function classifyShortcutContext(context: {
  appName: string | null;
  windowTitle: string | null;
  matchedKinds: readonly StepKind[];
}): StepKind[] {
  const hay = `${context.appName ?? ""} ${context.windowTitle ?? ""}`.trim();
  const hasPay = context.matchedKinds.includes("pay");
  const hasSend = context.matchedKinds.includes("send");
  const kinds: StepKind[] = [];
  if (hasPay && PAYMENT_CONTEXT_RE.test(hay)) kinds.push("pay");
  if (hasSend && MESSAGE_CONTEXT_RE.test(hay)) kinds.push("send");
  return kinds;
}
