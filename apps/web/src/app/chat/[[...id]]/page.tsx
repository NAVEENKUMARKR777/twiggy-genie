"use client";

import { useParams } from "next/navigation";
import { ChatScreen } from "@/components/ChatScreen";

export default function ChatPage() {
  const params = useParams<{ id?: string[] }>();
  return <ChatScreen routeId={params.id?.[0]} />;
}
