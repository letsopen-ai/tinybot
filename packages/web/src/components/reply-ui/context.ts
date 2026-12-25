import { createContext } from "react";
import type { FormValues } from "@tinybots/protocol";

export type FormSubmitResult = { ok: true } | { ok: false; message: string };

export interface ReplyFormsContext {
  /** The values last submitted for this form, when it has been answered. */
  answer: (elementId: string) => FormValues | undefined;
  submit: (elementId: string, values: FormValues, submissionId: string) => Promise<FormSubmitResult>;
}

export interface ReplyActionContextValue {
  /** `option` is the tapped index of a `Choices` element. */
  pressElement?: (element: unknown, option?: number) => void;
  elementId?: (element: unknown) => string | undefined;
  forms?: ReplyFormsContext;
  /** The card is still streaming, so nothing in it may act yet. */
  live?: boolean;
}

export const ReplyActionContext = createContext<ReplyActionContextValue | null>(null);
