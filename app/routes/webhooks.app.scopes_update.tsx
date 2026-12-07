import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload, session } = await authenticate.webhook(request);

  if (
    typeof payload !== "object" ||
    payload === null ||
    !("current" in payload) ||
    !Array.isArray(payload.current) ||
    !payload.current.every((scope: unknown) => typeof scope === "string")
  ) {
    return new Response("Invalid scope update payload.", { status: 400 });
  }

  if (session) {
    await db.session.update({
      where: { id: session.id },
      data: { scope: payload.current.join(",") },
    });
  }

  return new Response(null, { status: 200 });
};
