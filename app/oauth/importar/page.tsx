"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

type Preview = { fecha:string; duracion_minutos:number|null; ejercicios:Array<{id:string;nombre:string;series:Array<{peso:number|null;repeticiones:number}>}> };
function Importar() {
  const id=useSearchParams().get("id");
  const supabase=useMemo(()=>createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!),[]);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [msg,setMsg]=useState("Cargando la revisión…");
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(false);
  const url="/api/oauth/importar?id="+encodeURIComponent(id??"");
  useEffect(()=>{
    let active=true;
    async function read() {
      const {data}=await supabase.auth.getSession();
      if (!data.session) {
        window.location.assign("/login?next="+encodeURIComponent("/oauth/importar?id="+encodeURIComponent(id??"")));
        return;
      }
      const r=await fetch(url,{headers:{authorization:"Bearer "+data.session.access_token}});
      const j=await r.json(); if (!active) return;
      if (!r.ok) return setMsg(j.error??"Importación no disponible.");
      setPreview(j.entreno); setDone(!!j.sesion_id); setMsg(j.sesion_id?"Entrenamiento ya guardado.":"");
    }
    void read().catch(()=>{if(active)setMsg("No se pudo cargar la importación.");});
    return ()=>{active=false;};
  },[supabase,url,id]);
  async function confirmar() {
    setBusy(true);
    try {
      const {data}=await supabase.auth.getSession(); if(!data.session) throw new Error("Vuelve a iniciar sesión.");
      const r=await fetch(url,{method:"POST",headers:{authorization:"Bearer "+data.session.access_token}});
      const j=await r.json(); if(!r.ok||!j.sesion_id) throw new Error(j.error??"No se pudo guardar.");
      setDone(true); setMsg(j.ya_importado?"Ese entrenamiento ya estaba guardado.":"Entrenamiento guardado.");
    } catch (e) {setMsg(e instanceof Error?e.message:"No se pudo guardar.");}
    finally {setBusy(false);}
  }
  return <main className="mx-auto max-w-xl p-6 space-y-4">
    <h1 className="text-xl font-semibold">Revisar entrenamiento</h1>
    {msg && <p role="status">{msg}</p>}
    {preview && <><p>{preview.fecha} · {preview.duracion_minutos===null?"Duración no registrada":`${preview.duracion_minutos} min`}</p>
      <ul className="space-y-3">{preview.ejercicios.map(e=><li key={e.id}><strong>{e.nombre}</strong><ol className="list-decimal pl-5">{e.series.map((s,i)=><li key={i}>{s.repeticiones} repeticiones · {s.peso===null?"sin peso registrado":`${s.peso} kg`}</li>)}</ol></li>)}</ul>
      {!done&&<button type="button" className="rounded border px-4 py-2" disabled={busy} onClick={confirmar}>Confirmar y guardar entrenamiento</button>}</>}
  </main>;
}
export default function ImportarPage(){return <Suspense fallback={<p>Cargando…</p>}><Importar/></Suspense>;}
