import Image from "next/image";
import { Lock, Zap } from "lucide-react";
import { StatusOptimizer } from "@/components/StatusOptimizer";

export default function Home() {
  return (
    <div className="flex flex-1 flex-col overflow-x-hidden">
      <header className="border-b border-zinc-900 bg-zinc-950/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-3.5">
          <div className="flex items-center">
            <Image
              src="/logo-ligero-dark.png"
              alt="Ligero — Optimizador HD"
              width={160}
              height={68}
              priority
              className="h-9 w-auto sm:h-11"
            />
          </div>

          <div className="flex items-center gap-3 text-[11px] text-zinc-400 sm:gap-4 sm:text-xs">
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3.5 w-3.5 text-emerald-400" />
              <span className="hidden xs:inline sm:inline">100 % local</span>
              <span className="sm:hidden">Privado</span>
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <Zap className="h-3.5 w-3.5 text-emerald-400" />
              Sin marca de agua
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-5 sm:px-6 sm:py-10">
        <section className="mb-5 max-w-2xl sm:mb-8">
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-4xl">
            Sube tus Estados de WhatsApp con{" "}
            <span className="text-emerald-400">nitidez real</span>
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400 sm:mt-3 sm:text-base">
            Pre-comprime tus videos e imágenes en el punto exacto que WhatsApp
            acepta sin destruir la calidad. Todo ocurre localmente en tu
            teléfono o PC: tus archivos nunca se envían a ningún servidor.
          </p>
        </section>

        <StatusOptimizer />
      </main>

      <footer className="border-t border-zinc-900 py-5 text-center text-[11px] text-zinc-500 sm:py-6 sm:text-xs">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          Ligero · Procesamiento local vía FFmpeg x264, WebCodecs y MozJPEG · Sin servidores, sin rastreo, sin marcas de agua.
        </div>
      </footer>
    </div>
  );
}
