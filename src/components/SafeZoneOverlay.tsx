"use client";

import { ChevronLeft, ChevronUp, MoreVertical } from "lucide-react";

export function SafeZoneOverlay() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3 text-white"
    >
      {/* Top WhatsApp Status Chrome */}
      <div className="space-y-2 rounded-xl bg-gradient-to-b from-black/75 via-black/40 to-transparent p-2">
        <div className="flex gap-1">
          <span className="h-0.5 flex-1 rounded-full bg-white" />
          <span className="h-0.5 flex-1 rounded-full bg-white/35" />
        </div>
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <ChevronLeft className="h-4 w-4 opacity-90" />
            <div className="h-6 w-6 rounded-full border border-emerald-400 bg-emerald-600/80 flex items-center justify-center text-[10px] font-bold">
              TÚ
            </div>
            <div className="leading-tight">
              <p className="font-semibold text-[11px]">Mi estado</p>
              <p className="text-[10px] text-white/75">Justo ahora</p>
            </div>
          </div>
          <MoreVertical className="h-4 w-4 opacity-80" />
        </div>
      </div>

      {/* Safe-zone guide */}
      <div className="mx-3 my-auto rounded-lg border border-dashed border-emerald-400/50 bg-emerald-500/5 px-2 py-1 text-center">
        <span className="text-[10px] font-medium uppercase tracking-wider text-emerald-300/90">
          Zona visible segura
        </span>
      </div>

      {/* Bottom WhatsApp Reply Chrome */}
      <div className="flex flex-col items-center gap-1 rounded-xl bg-gradient-to-t from-black/80 via-black/45 to-transparent pb-1 pt-4">
        <ChevronUp className="h-4 w-4 opacity-80" />
        <span className="rounded-full bg-white/15 px-4 py-1 text-[11px] font-medium backdrop-blur-sm">
          Responder
        </span>
      </div>
    </div>
  );
}
