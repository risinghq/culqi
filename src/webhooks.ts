import type { Culqi } from "./client";
import type { CulqiEvent } from "./types";

/** What Culqi posts to a webhook URL. `data` is a JSON string. */
export interface WebhookBody {
  object: "event";
  id: string;
  type: string;
  creation_date: number;
  data: string;
}

export interface ResolvedEvent {
  /** The event as Culqi has it, not as the sender claimed it. */
  event: CulqiEvent;
  /** The object the event names, fetched now. `null` for a type with no fetch. */
  resource: Record<string, unknown> | null;
}

/** Culqi object id prefix -> how to fetch it. */
const FETCHERS: Record<string, (culqi: Culqi, id: string) => Promise<unknown>> =
  {
    chr: (c, id) => c.charges.get(id),
    ref: (c, id) => c.refunds.get(id),
    cus: (c, id) => c.customers.get(id),
    crd: (c, id) => c.cards.get(id),
    tkn: (c, id) => c.tokens.get(id),
    pln: (c, id) => c.plans.get(id),
    sxn: (c, id) => c.subscriptions.get(id),
    ord: (c, id) => c.orders.get(id),
  };

function isWebhookBody(value: unknown): value is WebhookBody {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as WebhookBody).object === "event" &&
    typeof (value as WebhookBody).id === "string"
  );
}

export async function resolveEvent(
  culqi: Culqi,
  body: unknown,
): Promise<ResolvedEvent> {
  if (!isWebhookBody(body)) throw new Error("Not a Culqi event body");
  const event = await culqi.events.get(body.id);

  const named = (
    typeof event.data === "string" ? JSON.parse(event.data) : event.data
  ) as { id?: unknown };
  const id = typeof named.id === "string" ? named.id : undefined;
  const fetcher = id ? FETCHERS[id.split("_")[0] ?? ""] : undefined;
  const resource =
    id && fetcher
      ? ((await fetcher(culqi, id)) as Record<string, unknown>)
      : null;
  return { event, resource };
}
