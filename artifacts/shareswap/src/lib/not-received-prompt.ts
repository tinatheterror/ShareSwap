/** Wording for the owner's "Not received" confirmation: a rental says "renter", everything else "borrower". */
export function notReceivedPrompt(requestType: string | null | undefined) {
  const who = requestType === "RENT" ? "renter" : "borrower";
  return {
    title: "Item not received?",
    message: `The ${who} will be told you haven't received it, and the request goes back to in progress.`,
  };
}
