import React from "react";
import { PageHeader } from "@/components/PageHeader";

// Kept for the screens that already use it (Achievements, Play Games, Invite Friends): the shared page banner.
export function ScreenHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  return <PageHeader title={title} onBack={onBack} />;
}
