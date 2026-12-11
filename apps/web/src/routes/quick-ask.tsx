import { createFileRoute } from "@tanstack/react-router";

import { QuickAskPage } from "../components/quickAsk/QuickAskPage";

export const Route = createFileRoute("/quick-ask")({
  component: QuickAskPage,
});
