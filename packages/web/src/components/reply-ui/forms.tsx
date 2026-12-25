import { useContext, useId, useRef, useState, type FormEvent } from "react";
import type { ComponentRenderProps } from "@json-render/react";
import {
  checkFormValues,
  choiceMessage,
  formSummaryLines,
  initialFormValues,
  sliderRange,
  visibleFormFields,
  type FormField,
  type FormValue,
  type FormValues,
} from "@tinybots/protocol";
import { Button } from "@/components/ui/button";
import { ReplyActionContext } from "./context";
import type { ReplyProps } from "./text";

export function ReplyChoices({ element }: ComponentRenderProps<ReplyProps<"Choices">>) {
  const context = useContext(ReplyActionContext);
  const { title, options } = element.props;
  const titleId = useId();
  return (
    <div className="replyChoices" role="group" {...(title ? { "aria-labelledby": titleId } : {})}>
      {title ? (
        <div id={titleId} className="replyCardTitle">
          {title}
        </div>
      ) : null}
      {(options ?? []).map((option, index) => {
        const message = choiceMessage(option);
        // The owner must always see what a tap will send as them.
        const differs = message.toLowerCase() !== option.label.trim().toLowerCase();
        return (
          <Button
            key={index}
            size="sm"
            variant={option.primary ? "solid" : "surface"}
            isDisabled={context?.live === true}
            className={`replyAction replyActionDetailed replyChoice ${option.primary ? "replyActionPrimary" : "replyActionSubtle"}`}
            onPress={() => context?.pressElement?.(element, index)}
          >
            <span>{option.label}</span>
            {option.description ? (
              <span className="replyActionMessage">{option.description}</span>
            ) : null}
            {differs ? <span className="replyActionMessage">Sends “{message}”</span> : null}
          </Button>
        );
      })}
    </div>
  );
}

function newSubmissionId(): string {
  // randomUUID needs a secure context; a Hub on a LAN address may not be one.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** Number inputs hold text while being typed. */
function typedValues(fields: readonly FormField[], values: FormValues): FormValues {
  const typed = { ...values };
  for (const field of fields) {
    const value = typed[field.name];
    if (field.kind !== "number" || typeof value !== "string") continue;
    if (value.trim() !== "" && Number.isFinite(Number(value))) typed[field.name] = Number(value);
  }
  return typed;
}

function FieldInput({
  field,
  id,
  value,
  disabled,
  invalid,
  onChange,
}: {
  field: FormField;
  id: string;
  value: FormValue | undefined;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: FormValue) => void;
}) {
  const common = {
    id,
    disabled,
    required: field.required === true,
    ...(invalid ? { "aria-invalid": true } : {}),
  };
  const text = value === undefined ? "" : String(value);
  const placeholder = field.placeholder ? { placeholder: field.placeholder } : {};
  const limits = {
    ...(field.min !== undefined ? { min: field.min } : {}),
    ...(field.max !== undefined ? { max: field.max } : {}),
    ...(field.step !== undefined ? { step: field.step } : {}),
  };
  switch (field.kind) {
    case "textarea":
      return (
        <textarea
          {...common}
          {...placeholder}
          className="replyInput"
          rows={3}
          maxLength={4000}
          value={text}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "select":
      return (
        <select
          {...common}
          className="replyInput"
          value={text}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{field.placeholder ?? "Choose…"}</option>
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    case "slider": {
      const range = sliderRange(field);
      return (
        <div className="replySlider">
          <input
            {...common}
            {...limits}
            {...range}
            type="range"
            value={text}
            onChange={(event) => onChange(Number(event.target.value))}
          />
          <output htmlFor={id}>{text}</output>
        </div>
      );
    }
    default:
      return (
        <input
          {...common}
          {...placeholder}
          {...(field.kind === "number" ? limits : {})}
          {...(field.kind === "text" ? { maxLength: 500 } : {})}
          className="replyInput"
          type={field.kind}
          value={text}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
}

export function ReplyForm({ element }: ComponentRenderProps<ReplyProps<"Form"> & { subtle?: boolean }>) {
  const context = useContext(ReplyActionContext);
  const { title, description, submitLabel, subtle } = element.props;
  const fields: readonly FormField[] = element.props.fields ?? [];
  const id = useId();
  const elementId = context?.elementId?.(element);
  const [edits, setEdits] = useState<FormValues>({});
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState<FormValues | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ reason: string; field?: string } | null>(null);
  const submissionId = useRef<string | null>(null);
  const busy = useRef(false);
  const live = context?.live === true;
  const answer = (elementId ? context?.forms?.answer(elementId) : undefined) ?? sent;
  const heading = title ? <div className="replyCardTitle">{title}</div> : null;

  if (answer && !editing) {
    return (
      <div className="replyForm replyFormAnswered">
        {heading}
        <span className="replyBadge replyBadgeTone replyTone-ok" role="status">
          Answered
        </span>
        <ul className="replyList">
          {formSummaryLines(fields, answer).map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
        <Button
          size="sm"
          variant="surface"
          className="replyAction replyActionSubtle self-start rounded-full"
          onPress={() => {
            setEdits({});
            setError(null);
            submissionId.current = null;
            setEditing(true);
          }}
        >
          Edit
        </Button>
      </div>
    );
  }

  // Editing starts from what was sent; a new form starts from its defaults.
  const base = initialFormValues(fields);
  if (answer) {
    for (const field of fields) if (field.kind !== "slider") delete base[field.name];
    Object.assign(base, answer);
  }
  const current: FormValues = { ...base, ...edits };
  const visible = visibleFormFields(fields, typedValues(fields, current));
  const set = (name: string, value: FormValue) => {
    setEdits((previous) => ({ ...previous, [name]: value }));
    setError(null);
    // Changed answers are a new submission; a plain retry keeps its id.
    submissionId.current = null;
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (live || busy.current || !elementId) return;
    const shown = Object.fromEntries(
      Object.entries(typedValues(fields, current)).filter(([name]) => visible.has(name)),
    );
    const checked = checkFormValues(fields, shown);
    if (!checked.ok) {
      setError(checked);
      return;
    }
    busy.current = true;
    setSending(true);
    setError(null);
    submissionId.current ??= newSubmissionId();
    const result = await context?.forms?.submit(elementId, checked.values, submissionId.current);
    busy.current = false;
    setSending(false);
    if (!result) return;
    if (!result.ok) {
      setError({ reason: result.message });
      return;
    }
    setSent(checked.values);
    setEditing(false);
  };

  return (
    <form className="replyForm" noValidate onSubmit={submit}>
      {heading}
      {description ? <p className="replyText">{description}</p> : null}
      {fields
        .filter((field) => visible.has(field.name))
        .map((field) => {
          const inputId = `${id}-${field.name}`;
          const disabled = live || sending;
          const invalid = error?.field === field.name;
          const label = (
            <>
              {field.label}
              {field.required ? <span aria-hidden="true"> *</span> : null}
            </>
          );
          const value = current[field.name];
          if (field.kind === "toggle") {
            return (
              <label key={field.name} className="replyCheck">
                <input
                  type="checkbox"
                  role="switch"
                  disabled={disabled}
                  required={field.required === true}
                  checked={value === true}
                  onChange={(event) => set(field.name, event.target.checked)}
                />
                <span>{label}</span>
              </label>
            );
          }
          if (field.kind === "multiselect") {
            const chosen = Array.isArray(value) ? value : [];
            return (
              <fieldset key={field.name} className="replyField" disabled={disabled}>
                <legend>{label}</legend>
                {field.options?.map((option) => (
                  <label key={option} className="replyCheck">
                    <input
                      type="checkbox"
                      checked={chosen.includes(option)}
                      onChange={(event) =>
                        set(
                          field.name,
                          (field.options ?? []).filter((candidate) =>
                            candidate === option ? event.target.checked : chosen.includes(candidate),
                          ),
                        )
                      }
                    />
                    <span>{option}</span>
                  </label>
                ))}
              </fieldset>
            );
          }
          return (
            <div key={field.name} className="replyField">
              <label htmlFor={inputId}>{label}</label>
              <FieldInput
                field={field}
                id={inputId}
                value={value}
                disabled={disabled}
                invalid={invalid}
                onChange={(next) => set(field.name, next)}
              />
            </div>
          );
        })}
      {error ? (
        <p className="replyFormError" role="alert">
          {error.reason}
        </p>
      ) : null}
      <div className="replyFormActions">
        <Button
          type="submit"
          size="sm"
          variant={subtle ? "surface" : "solid"}
          isDisabled={live || sending}
          className={`replyAction rounded-full ${subtle ? "replyActionSubtle" : "replyActionPrimary"}`}
        >
          {submitLabel ?? "Send"}
        </Button>
        {answer ? (
          <Button
            size="sm"
            variant="surface"
            className="replyAction replyActionSubtle rounded-full"
            onPress={() => setEditing(false)}
          >
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
