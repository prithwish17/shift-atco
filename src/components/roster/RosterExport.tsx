import { useState } from "react";
import { format } from "date-fns";
import { Download, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import type { BoardSnapshot } from "./boardSnapshot";

function download(file: File) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export default function RosterExport(props: BoardSnapshot) {
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<File | null>(null);
  const { group, date, model } = props;
  if (!model && ![group.members, group.extraDuty, group.dutyChange, group.onLeave].some(list => list.length)) return null;

  const title = `${group.name} shift roster · ${format(date, "d MMM yyyy")}`;
  const text = `${title}\n\nVisit https://atcora.in to view your duty roster, leave balances, and other workplace information in one place.`;
  const canShare = (file: File) => !!navigator.share && !!navigator.canShare?.({ files: [file] });

  async function share(file: File) {
    try {
      if (!canShare(file)) return setReady(file);
      await navigator.share({ files: [file], title, text });
      setReady(null);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      // Some mobile browsers require a fresh tap after rendering the board.
      setReady(file);
      if (ready) toast.error("Sharing failed. Download the PDF to share it manually.");
    }
  }

  async function prepare(action: "download" | "share") {
    setBusy(true);
    try {
      const { createBoardPdf } = await import("./boardSnapshot");
      const file = await createBoardPdf(props);
      if (action === "download") download(file);
      else await share(file);
    } catch {
      toast.error("Could not prepare the roster. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex gap-1" aria-busy={busy}>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => prepare("download")}
        className="gap-1 rounded-full px-2 text-xs" title="Download the full shift as a 4K landscape PDF">
        <Download className="size-3.5" /> Download PDF
      </Button>
      <Button type="button" size="sm" disabled={busy} onClick={() => prepare("share")}
        className="gap-1 rounded-full px-2 text-xs" title="Share the full shift as a 4K landscape PDF">
        <Share2 className="size-3.5" /> Share PDF
      </Button>
      <Dialog open={!!ready} onOpenChange={open => { if (!open) setReady(null); }}>
        {ready && <DialogContent className="max-w-[min(92vw,26rem)]">
          <DialogHeader>
            <DialogTitle>Share roster PDF</DialogTitle>
            <DialogDescription>
              {canShare(ready) ? "Your PDF is ready to share." : "This browser can’t share this PDF directly. Download the PDF and copy the message to send with it."}
            </DialogDescription>
          </DialogHeader>
          <p className="break-words text-sm font-medium">{ready.name}</p>
          <p className="select-text whitespace-pre-line text-sm">{text}</p>
          {canShare(ready) && <Button onClick={() => share(ready)}>Share PDF</Button>}
          <Button variant="outline" onClick={() => download(ready)}>Download PDF</Button>
          <Button variant="outline" onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              toast.success("Message copied");
            } catch {
              toast.error("Select the message above to copy it manually.");
            }
          }}>Copy message</Button>
        </DialogContent>}
      </Dialog>
    </div>
  );
}
