import { NextResponse } from "next/server";
import { searchBookSegments } from "@/lib/actions/book.action";

// Vapi calls this during a conversation when the assistant uses its searchBook tool.
// Each passage is about 500 words, so keep this low to limit the text read per search.
const MAX_PASSAGES = 3;

const NO_RESULTS =
  "No matching passages were found in this book. Do not invent content. Tell the listener you can't place that part and ask them to rephrase it.";

type ToolCall = {
  id: string;
  function?: { name?: string; arguments?: string | Record<string, unknown> };
};

const parseArguments = (args: unknown): Record<string, unknown> => {
  if (typeof args !== "string") return (args as Record<string, unknown>) ?? {};
  try {
    return JSON.parse(args);
  } catch {
    return {};
  }
};

const runSearch = async (toolCall: ToolCall) => {
  const name = toolCall.function?.name ?? "searchBook";
  const reply = (body: { result: string } | { error: string }) => ({
    name,
    toolCallId: toolCall.id,
    ...body,
  });

  if (name !== "searchBook") {
    return reply({ error: `Unknown tool: ${name}` });
  }

  const { bookId, query } = parseArguments(toolCall.function?.arguments);

  if (typeof bookId !== "string" || !/^[a-f\d]{24}$/i.test(bookId)) {
    return reply({ error: "Invalid bookId." });
  }
  if (typeof query !== "string") {
    return reply({ error: "Missing query." });
  }

  const search = await searchBookSegments(bookId, query, MAX_PASSAGES);
  if (!search.success) {
    return reply({ error: "The book search failed." });
  }

  const passages = (search.data as { content: string }[]).map((segment) =>
    segment.content.replace(/\s+/g, " ").trim(),
  );

  return reply({
    result: passages.length > 0 ? passages.join(" --- ") : NO_RESULTS,
  });
};

export async function POST(request: Request) {
  // Vapi has no user session, so a shared secret keeps book text from being public.
  const secret = process.env.VAPI_TOOL_SECRET;
  if (!secret || request.headers.get("x-vapi-tool-secret") !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const toolCalls: ToolCall[] = body?.message?.toolCallList ?? [];

  const results = await Promise.all(toolCalls.map(runSearch));
  return NextResponse.json({ results });
}
