import { applySpecPatch, splitSpecText, type Spec } from "@json-render/core";

/**
 * Sanitized copy of the real model reply that triggered the missing-card bug:
 * the model declared /elements/card children in display order but forgot to
 * include time2–time5 and score2–score4, which it added later via patches.
 * Private document content is replaced with placeholders; structure, element
 * ids and the patch layout are unchanged.
 */
export const INCOMPLETE_CHILDREN_REPLY = [
  "Here is the card:",
  "",
  "```spec",
  '{"op":"add","path":"/root","value":"card"}',
  "",
  '{"op":"add","path":"/elements/card","value":{"type":"Card","props":{"title":"Placeholder program · 12-week plan"},"children":["tags","summary","d1","h_goal","goal","d2","h_modules","modules","d3","h_time","time","d4","h_matrix","matrix","d5","h_score","score","d6","h_kpi","kpi","d7","h_view","view"]}}',
  "",
  '{"op":"add","path":"/elements/tags","value":{"type":"Text","props":{"text":"Placeholder badges"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/summary","value":{"type":"Text","props":{"text":"Placeholder summary"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d1","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_goal","value":{"type":"Text","props":{"text":"Placeholder heading goals"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/goal","value":{"type":"Text","props":{"text":"Placeholder goal detail"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d2","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_modules","value":{"type":"Text","props":{"text":"Placeholder heading modules"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/modules","value":{"type":"List","props":{"items":["Placeholder module A","Placeholder module B"]},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d3","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_time","value":{"type":"Text","props":{"text":"Placeholder heading timeline"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/time","value":{"type":"KeyValue","props":{"label":"Phase 1","value":"Placeholder phase one"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/time2","value":{"type":"KeyValue","props":{"label":"Phase 2","value":"Placeholder phase two"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/time3","value":{"type":"KeyValue","props":{"label":"Phase 3","value":"Placeholder phase three"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/time4","value":{"type":"KeyValue","props":{"label":"Phase 4","value":"Placeholder phase four"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/time5","value":{"type":"KeyValue","props":{"label":"Phase 5","value":"Placeholder phase five"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d4","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_matrix","value":{"type":"Text","props":{"text":"Placeholder heading inventory"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/matrix","value":{"type":"List","props":{"items":["Placeholder inventory A","Placeholder inventory B"]},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d5","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_score","value":{"type":"Text","props":{"text":"Placeholder heading scoring"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/score","value":{"type":"Text","props":{"text":"Placeholder scoring weights"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/score2","value":{"type":"KeyValue","props":{"label":"Score band 2","value":"Placeholder band two"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/score3","value":{"type":"KeyValue","props":{"label":"Score band 3","value":"Placeholder band three"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/score4","value":{"type":"KeyValue","props":{"label":"Score band 4","value":"Placeholder band four"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d6","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_kpi","value":{"type":"Text","props":{"text":"Placeholder heading metrics"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/kpi","value":{"type":"List","props":{"items":["Placeholder metric A","Placeholder metric B"]},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/d7","value":{"type":"Divider","props":{},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/h_view","value":{"type":"Text","props":{"text":"Placeholder heading notes"},"children":[]}}',
  "",
  '{"op":"add","path":"/elements/view","value":{"type":"List","props":{"items":["Placeholder note A","Placeholder note B"]},"children":[]}}',
  "```",
  "",
  "Note: I did not list every child id in /elements/card (time2–time5 and score2–score4 were added later), so the card may only show the listed elements.",
].join("\n");

/** The unrepaired spec exactly as the model's patches produce it. */
export function incompleteChildrenRawSpec(): Spec {
  const { segments } = splitSpecText(INCOMPLETE_CHILDREN_REPLY);
  const spec: Spec = { root: "", elements: {} };
  for (const segment of segments) {
    if (segment.type === "patch") applySpecPatch(spec, segment.patch);
  }
  return spec;
}
