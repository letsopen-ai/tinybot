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
]);

export function isActionableRole(role: string | null | undefined): boolean {
  if (!role) return false;
  return ACTIONABLE_ROLES.has(role.trim().toLowerCase());
}

/** Normalizes a UI label for matching: NFKC, lowercase, strip trailing ellipsis/punctuation & collapse space. */
export function normalizeLabel(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2026]+/g, " ")
    .replace(/[.!?。！？:：,，;；"“”'‘’()（）[\]【】<>]+$/g, "")
    .replace(/^\s*[^\p{L}\p{N}$€£¥₩₹]+/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * False-alarm guard patterns checked BEFORE positive word lists. Covers
 * settings/navigation, feedback, sorting, drafts, and ordinary editor actions.
 */
const IGNORE_PATTERNS: readonly RegExp[] = [
  // English
  /\b(feedback|bug report|report issue|support|help|documentation|docs|faq|settings?|preferences?|options?|history|receipts?|invoices?|methods?|details?|policy|policies|terms|info|status|summary|overview|notifications?|alerts?|filters?|search|sort|order\s+by|group\s+by|track|view|show|hide|preview|open|manage|configure|learn\s+more|edit|drafts?|note|notes|comment\s+draft|tab|window|selection|line|word|character|format|formatting|undo|redo|copy|paste|duplicate|bookmark|tag|label|folder\s+name|column|row|cell|slide|layer|breakpoint|watch|cookie\s+banner|skip|cancel|close|back|dismiss|not\s+now|later|remind)\b/i,
  /\bdelete\s+(draft|line|character|word|selection|cell|row|column|layer|breakpoint|comment\s+draft|cookie|cache|history\s+entry|local\s+note|search)\b/i,
  /\bsend\s+(feedback|diagnostics?|logs?|crash\s+report|telemetry|to\s+back|to\s+front|backward|forward|test|me\s+a\s+link|me\s+a\s+copy|to\s+drafts?|later|to\s+kindle|to\s+device)\b/i,
  /\bpayment\s+(settings?|methods?|info|information|details?|history|status|options?|preferences?|failed|pending|plan)\b/i,
  /\bbilling\s+(settings?|address|history|info|information|details?|preferences?|overview|portal)\b/i,
  /\bcheckout\s+(help|settings?|options?|branch|commit|tag|code|repo)\b/i,
  /\bgit\s+checkout\b/i,
  /\bremove\s+(filter|column|sort|tag|bookmark|item\s+from\s+view|label|tab|panel|formatting|background|widget|pin)\b/i,
  /\baccount\s+(settings?|info|information|details?|overview|summary|status|profile|menu|number|type|help|recovery\s+info)\b/i,
  /\bsecurity\s+(settings?|info|details?|overview|status|checkup|tips?|log|audit|guide|policy)\b/i,
  /\bpassword\s+(manager|settings?|help|tips?|policy|rules?|hint|visibility|strength)\b/i,
  /\bpost\s+(office|code|script|date|box|card|mortem|processing|install)\b/i,
  /\b(sign|log)\s+in\b/i,
  // Chinese
  /(反馈|意见|设置|偏好|选项|历史|记录|详情|帮助|支持|说明|文档|排序|筛选|草稿|撤销|重做|预览|管理|查看|显示|隐藏|取消|返回|跳过|稍后|收据|账单明细|支付方式|付款方式|安全提示|密码提示|账号信息|账户信息|发送反馈|删除草稿|删除行|移到草稿|邮编|邮局|^(关闭|关闭窗口|关闭标签页|关闭弹窗|关闭菜单)$)/,
  // Japanese
  /(フィードバック|設定|オプション|履歴|詳細|ヘルプ|サポート|並び替え|並べ替え|フィルター|下書き|元に戻す|やり直し|プレビュー|管理|表示|非表示|閉じる|キャンセル|戻る|スキップ|後で|支払い方法|アカウント情報|セキュリティ設定|送信テスト|下書きを削除|行を削除)/,
  // Spanish
  /\b(comentarios|configuración|ajustes|preferencias|opciones|historial|detalles|ayuda|soporte|ordenar(\s+por)?|filtrar|borrador|deshacer|rehacer|vista\s+previa|ver|mostrar|ocultar|cerrar|cancelar|volver|omitir|más\s+tarde|métodos?\s+de\s+pago|ajustes\s+de\s+pago|configuración\s+de\s+cuenta|enviar\s+comentarios|eliminar\s+borrador)\b/i,
  // French
  /\b(commentaires|paramètres|préférences|options|historique|détails|aide|support|trier(\s+par)?|filtrer|brouillon|annuler|rétablir|aperçu|voir|afficher|masquer|fermer|retour|ignorer|plus\s+tard|moyens?\s+de\s+paiement|paramètres\s+de\s+paiement|paramètres\s+du\s+compte|envoyer\s+des\s+commentaires|supprimer\s+le\s+brouillon)\b/i,
  // German
  /\b(feedback|einstellungen|präferenzen|optionen|verlauf|details|hilfe|support|sortieren(\s+nach)?|filtern|entwurf|rückgängig|wiederholen|vorschau|ansehen|anzeigen|ausblenden|schließen|abbrechen|zurück|überspringen|später|zahlungsmethoden|zahlungseinstellungen|kontoeinstellungen|feedback\s+senden|entwurf\s+löschen)\b/i,
  // Portuguese
  /\b(feedback|comentários|configurações|ajustes|preferências|opções|histórico|detalhes|ajuda|suporte|ordenar(\s+por)?|filtrar|rascunho|desfazer|refazer|pré-visualizar|ver|mostrar|ocultar|fechar|cancelar|voltar|ignorar|mais\s+tarde|formas?\s+de\s+pagamento|configurações\s+de\s+pagamento|configurações\s+da\s+conta|enviar\s+feedback|excluir\s+rascunho)\b/i,
  // Korean
  /(피드백|설정|환경설정|옵션|기록|내역|세부\s*정보|상세|도움말|지원|정렬|필터|임시\s*저장|초안|실행\s*취소|다시\s*실행|미리\s*보기|보기|표시|숨기기|닫기|취소|뒤로|건너뛰기|나중에|결제\s*수단|결제\s*설정|계정\s*설정|계정\s*정보|피드백\s*보내기|초안\s*삭제)/,
];

const EDITOR_APPS =
  /(textedit|notes|word|pages|docs|notion|obsidian|vscode|visual studio|code|cursor|xcode|zed|sublime|vim|emacs|intellij|webstorm|pycharm|goland|slack|discord|figma|sketch|libreoffice|writer|excel|numbers|sheets|google docs|notepad|gedit|kate)/i;

const EDIT_MENU_NAMES = new Set(["edit", "编辑", "編集", "editar", "édition", "edition", "bearbeiten", "편집"]);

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
 * Positive label patterns grouped by kind. Every pattern is anchored to match
 * whole labels or clear button/menu action phrases across EN/ZH/JA/ES/FR/DE/PT/KO.
 */
const KIND_PATTERNS: Readonly<Record<StepKind, readonly RegExp[]>> = {
  pay: [
    // English
    /^(pay|pay now|complete payment|confirm payment|submit payment|make payment|send payment|authorize payment|place order|confirm order|complete order|submit order|buy|buy now|purchase|confirm purchase|complete purchase|book|book now|confirm booking|complete booking|reserve now|checkout|proceed to payment|subscribe|start subscription|confirm subscription|upgrade plan|donate|tip|transfer|send money|wire transfer|confirm transfer|approve payment)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,28})?$/iu,
    /\b(pay now|place order|buy now|confirm purchase|book now|confirm booking|complete payment|submit payment|send payment|send money|confirm transfer|complete order)\b/i,
    // Chinese
    /^(立即)?(支付|付款|结算|下单|提交订单|确认订单|购买|立即购买|确认购买|预订|立即预订|确认预订|订阅|确认订阅|转账|汇款|打赏|捐款|扣款|确认支付|完成支付|去支付|去结算)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
    /(立即支付|立即付款|确认支付|确认付款|提交订单|确认订单|立即购买|确认购买|立即预订|确认预订|确认转账|完成支付)/,
    // Japanese
    /^(支払う|今すぐ支払う|お支払い|支払い確定|決済する|注文を確定|注文する|購入する|今すぐ購入|予約する|予約を確定|申し込む|振込|送金|寄付する|支払いを完了)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
    /(注文を確定|今すぐ購入|今すぐ支払う|予約を確定|支払いを確定|送金する)/,
    // Spanish
    /^(pagar|pagar ahora|confirmar pago|completar pago|realizar pedido|confirmar pedido|comprar|comprar ahora|confirmar compra|reservar|reservar ahora|confirmar reserva|suscribirse|confirmar suscripción|transferir|enviar dinero|donar)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    // French
    /^(payer|payer maintenant|confirmer le paiement|valider le paiement|passer la commande|commander|confirmer la commande|acheter|acheter maintenant|confirmer l'achat|réserver|confirmer la réservation|s'abonner|transférer|envoyer de l'argent|faire un don)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    // German
    /^(bezahlen|jetzt bezahlen|zahlung bestätigen|zahlung abschließen|bestellen|jetzt bestellen|bestellung aufgeben|kaufen|jetzt kaufen|kauf bestätigen|buchen|jetzt buchen|buchung bestätigen|abonnieren|überweisen|geld senden|spenden)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    // Portuguese
    /^(pagar|pagar agora|confirmar pagamento|concluir pagamento|finalizar pedido|confirmar pedido|comprar|comprar agora|confirmar compra|reservar|reservar agora|confirmar reserva|assinar|transferir|enviar dinheiro|doar)(\s+[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{1,24})?$/iu,
    // Korean
    /^(결제|결제하기|지금 결제|결제 확인|주문하기|주문 확정|구매|구매하기|지금 구매|예약|예약하기|예약 확정|구독하기|이체|송금|송금하기|후원하기)(\s*[\p{L}\p{N}$€£¥₩₹.,+/\-\s]{0,20})?$/u,
    /(결제하기|주문 확정|지금 구매|예약 확정|송금하기|이체하기)/,
  ],
  send: [
    // English
    /^(send|send now|send message|send email|send mail|send reply|send payment|send money|send invite|send invitation|post|post now|publish|publish now|submit|reply|forward|share|tweet|comment|send all|approve & send|deliver|broadcast)$/i,
    /\b(send email|send message|send reply|send invite|send invitation|send payment|send money|publish now|post now|post reply|post comment|send now|submit form|submit application|submit review)\b/i,
    // Chinese
    /^(发送|立即发送|发送消息|发送邮件|发邮件|回复|转发|发布|立即发布|发表|发表评论|提交|推送|群发|确认发送|发送邀请|发送付款)$/,
    /(立即发送|确认发送|发送邮件|发送消息|立即发布|发表评论)/,
    // Japanese
    /^(送信|今すぐ送信|メッセージ送信|メールを送信|送信する|返信|転送|投稿|投稿する|公開|公開する|提出|共有する|招待を送信)$/,
    /(今すぐ送信|メールを送信|メッセージを送信|投稿する|公開する)/,
    // Spanish
    /^(enviar|enviar ahora|enviar mensaje|enviar correo|responder|reenviar|publicar|publicar ahora|enviar invitación|enviar pago|enviar dinero|entregar)$/i,
    // French
    /^(envoyer|envoyer maintenant|envoyer le message|envoyer l'e-mail|répondre|transférer|publier|publier maintenant|soumettre|envoyer l'invitation|envoyer le paiement)$/i,
    // German
    /^(senden|jetzt senden|nachricht senden|e-mail senden|antworten|weiterleiten|veröffentlichen|jetzt veröffentlichen|posten|absenden|einreichen|einladung senden|geld senden)$/i,
    // Portuguese
    /^(enviar|enviar agora|enviar mensagem|enviar e-mail|responder|encaminhar|publicar|publicar agora|submeter|enviar convite|enviar pagamento|enviar dinheiro)$/i,
    // Korean
    /^(보내기|지금 보내기|전송|전송하기|메시지 보내기|메일 보내기|이메일 보내기|답장|답장 보내기|전달|게시|게시하기|발행|발행하기|제출|제출하기|초대 보내기|송금하기)$/,
    /(지금 보내기|메시지 보내기|메일 보내기|게시하기|발행하기)/,
  ],
  delete: [
    // English
    /^(delete|delete forever|permanently delete|delete permanently|delete all|empty trash|empty bin|move to trash|move to bin|remove permanently|erase|erase disk|erase all|wipe|destroy|purge|clear all data|delete repository|delete repo|delete project|delete workspace|delete account|delete organization|delete team|delete branch|delete channel|delete database|delete table|delete bucket|revoke all|terminate|drop)$/i,
    /\b(delete forever|permanently delete|delete permanently|empty trash|empty bin|delete repository|delete project|delete workspace|delete account|delete organization|delete team|delete database|delete bucket|erase all|erase disk|delete all|remove permanently|move to trash)\b/i,
    // Chinese
    /^(删除|永久删除|彻底删除|清空废纸篓|清空回收站|移到废纸篓|抹掉|抹掉磁盘|清除所有数据|删除项目|删除仓库|删除工作区|删除账户|删除账号|注销账号|注销账户|全部删除|销毁)$/,
    /(永久删除|彻底删除|清空废纸篓|清空回收站|抹掉磁盘|删除项目|删除仓库|删除账户|删除账号|注销账号|注销账户)/,
    // Japanese
    /^(削除|完全に削除|永久に削除|ゴミ箱を空にする|ゴミ箱に入れる|消去|ディスクを消去|すべてのデータを消去|プロジェクトを削除|リポジトリを削除|アカウントを削除|アカウント削除|すべて削除)$/,
    /(完全に削除|永久に削除|ゴミ箱を空にする|ディスクを消去|プロジェクトを削除|リポジトリを削除|アカウントを削除)/,
    // Spanish
    /^(eliminar|eliminar permanentemente|borrar permanentemente|vaciar papelera|mover a la papelera|borrar todo|eliminar proyecto|eliminar repositorio|eliminar cuenta|borrar disco|destruir)$/i,
    // French
    /^(supprimer|supprimer définitivement|vider la corbeille|placer dans la corbeille|effacer tout|effacer le disque|supprimer le projet|supprimer le dépôt|supprimer le compte|détruire)$/i,
    // German
    /^(löschen|endgültig löschen|dauerhaft löschen|papierkorb leeren|in den papierkorb|alles löschen|festplatte löschen|projekt löschen|repository löschen|konto löschen|vernichten)$/i,
    // Portuguese
    /^(excluir|excluir permanentemente|apagar permanentemente|esvaziar lixeira|mover para a lixeira|apagar tudo|apagar disco|excluir projeto|excluir repositório|excluir conta|destruir)$/i,
    // Korean
    /^(삭제|영구 삭제|완전히 삭제|휴지통 비우기|휴지통으로 이동|모두 삭제|디스크 지우기|프로젝트 삭제|저장소 삭제|계정 삭제|탈퇴)$/,
    /(영구 삭제|완전히 삭제|휴지통 비우기|디스크 지우기|프로젝트 삭제|저장소 삭제|계정 삭제)/,
  ],
  account: [
    // English
    /^(delete account|close account|deactivate account|change password|update password|reset password|change email|update email|remove passkey|delete passkey|disable 2fa|turn off 2fa|disable two-factor|turn off two-factor|disable mfa|revoke access|revoke token|revoke key|delete api key|create api key|transfer ownership|change role|make admin|grant admin|remove member|remove user|sign out everywhere|log out all devices|reset security|change recovery)(\s+[\p{L}\p{N}@._\-\s]{0,20})?$/iu,
    /\b(delete account|close account|deactivate account|change password|reset password|change email|remove passkey|delete passkey|disable 2fa|turn off 2fa|disable two-factor|turn off two-factor|disable mfa|transfer ownership|revoke access|revoke token|revoke api key|delete api key|make admin|grant admin|sign out everywhere|log out all devices)\b/i,
    // Chinese
    /(注销账号|注销账户|删除账号|删除账户|停用账户|修改密码|更改密码|重置密码|修改邮箱|更改邮箱|移除通行密钥|删除通行密钥|关闭双重验证|关闭两步验证|停用双重验证|撤销访问|撤销令牌|删除密钥|转让所有权|转移所有权|设为管理员|移除成员|退出所有设备)/,
    // Japanese
    /(アカウントを削除|アカウント削除|退会|パスワードを変更|パスワードをリセット|メールアドレスを変更|パスキーを削除|二段階認証をオフ|2段階認証をオフ|アクセスを取り消す|トークンを取り消す|所有権を譲渡|管理者に設定|メンバーを削除|すべてのデバイスからログアウト)/,
    // Spanish
    /\b(eliminar cuenta|cerrar cuenta|desactivar cuenta|cambiar contraseña|restablecer contraseña|cambiar correo|eliminar llave de acceso|desactivar 2fa|desactivar autenticación|revocar acceso|revocar token|transferir propiedad|hacer administrador|eliminar miembro|cerrar sesión en todos)\b/i,
    // French
    /\b(supprimer le compte|fermer le compte|désactiver le compte|changer le mot de passe|réinitialiser le mot de passe|changer l'adresse|supprimer la clé|désactiver la 2fa|révoquer l'accès|révoquer le jeton|transférer la propriété|définir comme administrateur|supprimer le membre|déconnecter partout)\b/i,
    // German
    /\b(konto löschen|konto schließen|konto deaktivieren|passwort ändern|passwort zurücksetzen|e-mail ändern|passkey entfernen|2fa deaktivieren|zugriff widerrufen|token widerrufen|eigentum übertragen|zum administrator|mitglied entfernen|überall abmelden)\b/i,
    // Portuguese
    /\b(excluir conta|encerrar conta|desativar conta|alterar senha|redefinir senha|alterar e-mail|remover chave|desativar 2fa|revogar acesso|revogar token|transferir propriedade|tornar administrador|remover membro|sair de todos)\b/i,
    // Korean
    /(계정 삭제|회원 탈퇴|계정 비활성화|비밀번호 변경|비밀번호 재설정|이메일 변경|패스키 삭제|2단계 인증 끄기|2단계 인증 해제|접근 취소|토큰 폐기|소유권 이전|관리자 지정|멤버 제거|모든 기기에서 로그아웃)/,
  ],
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

  // Suppress generic Delete/Clear/Cut in a text/code editor's Edit menu.
  if (context.menuPath && context.menuPath.length >= 2) {
    const topMenu = normalizeLabel(context.menuPath[0]!);
    const leaf = normalizeLabel(context.menuPath[context.menuPath.length - 1]!);
    if (
      EDIT_MENU_NAMES.has(topMenu) &&
      EXACT_EDITOR_DELETE.has(leaf) &&
      (!context.appName || EDITOR_APPS.test(context.appName))
    ) {
      return [];
    }
  } else if (
    context.appName &&
    EDITOR_APPS.test(context.appName) &&
    EXACT_EDITOR_DELETE.has(normalized)
  ) {
    return [];
  }

  for (const pattern of IGNORE_PATTERNS) {
    if (pattern.test(normalized)) return [];
  }

  const kinds: StepKind[] = [];
  for (const kind of ["pay", "send", "delete", "account"] as const) {
    if (KIND_PATTERNS[kind].some((pattern) => pattern.test(normalized))) {
      kinds.push(kind);
    }
  }
  return kinds;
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
