import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AppContext } from "../context";
import { notFound } from "../lib/errors";
import { checkoutGroup, groupView, openGroupOf, startGroup } from "../services/groups";
import { getSuggestions } from "../services/suggestions";
import type { UserContext } from "../services/users";
import {
  GroupCheckoutInputSchema,
  GroupCheckoutOutput,
  GroupRefInputSchema,
  GroupStartInputSchema,
  GroupStartOutput,
  GroupViewOutput,
  SuggestionsOutput,
} from "./schemas";
import { defineTool } from "./tools";

/** Group orders and time- or weather-based suggestions, on top of the core ordering tools. */
export function registerExtraTools(server: McpServer, ctx: AppContext, user: UserContext): void {
  const latestOpenCode = async () => {
    const open = await openGroupOf(ctx, user);
    if (!open)
      throw notFound("GROUP_NOT_FOUND", "There is no open group order. Start one with start_group_order.");
    return open.code;
  };

  defineTool(server, "get_suggestions", {
    title: "Suggestions for right now",
    description:
      "What to eat now: picks for the current meal time in India and the weather in the user's city, plus their usual order. Every pick is safe for the user's diet and allergies and from a restaurant accepting orders. Use when the user is undecided ('something nice', 'what should I eat').",
    input: z.object({}),
    output: SuggestionsOutput,
    annotations: { readOnlyHint: true },
    handler: () => getSuggestions(ctx, user),
  });

  defineTool(server, "start_group_order", {
    title: "Start a group order",
    description:
      "Start a group order from one restaurant and get a share link. Friends open the link, enter their own diet and allergies, and add dishes; the server checks each friend's dishes against that friend's restrictions. When everyone is done, call checkout_group_order, then preview_order and confirm with the user as usual.",
    input: GroupStartInputSchema,
    output: GroupStartOutput,
    handler: async (args) => {
      const { group } = await startGroup(ctx, user, args.restaurant_id);
      return {
        group,
        next_steps: `Share ${group.share_url ?? group.share_path} with friends (open for 3 hours). Then call checkout_group_order with code ${group.code}.`,
      };
    },
  });

  defineTool(server, "view_group_order", {
    title: "View a group order",
    description: "Who has joined a group order and what each person added, with the running total.",
    input: GroupRefInputSchema,
    output: GroupViewOutput,
    annotations: { readOnlyHint: true },
    handler: async (args) => ({ group: await groupView(ctx, args.code ?? (await latestOpenCode())) }),
  });

  defineTool(server, "checkout_group_order", {
    title: "Check out a group order",
    description:
      "Move everyone's dishes from the user's group order into the user's cart (each line keeps who it is for and stays checked against that person) and close the group. Next: preview_order, show it to the user and wait for their yes before place_order.",
    input: GroupCheckoutInputSchema,
    output: GroupCheckoutOutput,
    handler: async (args) =>
      checkoutGroup(ctx, user, args.code ?? (await latestOpenCode()), { replace_cart: args.replace_cart }),
  });
}
