import type { ComponentType } from "react";
import { ArrowLeftRight, CalendarOff, ShieldCheck, Timer } from "lucide-react";

import type { StatusBox } from "@/lib/rosterStatus";
import { cn } from "@/lib/utils";

/** The wall display's status boxes; `buildStatusBoxes` in lib/rosterStatus fills them. */

const BOX_STYLE: Record<StatusBox["key"], { icon: ComponentType<{ className?: string }>; tone: string }> = {
  leave: { icon: CalendarOff, tone: "rd-status-leave" },
  sar: { icon: ShieldCheck, tone: "rd-status-sar" },
  ope: { icon: Timer, tone: "rd-status-ope" },
  change: { icon: ArrowLeftRight, tone: "rd-status-change" },
};

export default function RosterStatusBoxes({ boxes }: { boxes: StatusBox[] }) {
  return (
    <div className="rd-status-grid">
      {boxes.map((box) => {
        const { icon: Icon, tone } = BOX_STYLE[box.key];
        return (
          <section key={box.key} className={cn("rd-status", tone)}>
            <header className="rd-status-head">
              <span className="rd-status-icon">
                <Icon className="h-4 w-4" />
              </span>
              <span className="rd-status-label">{box.label}</span>
              <span className="rd-status-count">{box.entries.length}</span>
            </header>
            {box.entries.length === 0 ? (
              <p className="rd-status-none">None</p>
            ) : (
              <ul className="rd-status-list">
                {box.entries.map((entry) => (
                  <li key={entry.key} className="rd-status-item">
                    <span className="rd-status-name">{entry.name}</span>
                    {entry.detail && <span className="rd-status-detail">{entry.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
