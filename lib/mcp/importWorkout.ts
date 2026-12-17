import { isIsoDate } from "@/lib/stats/load";
import { ToolInputError } from "./tools";

const fail = (message: string): never => { throw new ToolInputError(message); };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function obj(value: unknown, keys: string[]) {
  if (!record(value) || Object.keys(value).some(k => !keys.includes(k))) return fail("Formato no válido o campo no admitido.");
  return value;
}
const item = {
  type: "object", additionalProperties: false, required: ["nombre", "series"],
  properties: { nombre: { type: "string", minLength: 1, maxLength: 100 }, series: { type: "array", minItems: 1, maxItems: 20, items: {
    type: "object", additionalProperties: false, required: ["repeticiones"], properties: { repeticiones: {type:"integer", minimum: 1, maximum:500}, peso: {type:["number","null"],minimum:0,maximum:1000} },
  } } },
};
export const IMPORT_TOOL = {
  name: "preparar_importacion_entreno", title: "Preparar importación de un entreno",
  description: "Prepara, sin guardar, una sesión de fuerza completada. Devuelve enlace privado para que el titular revise y confirme en Lido Mare. Usa nombres exactos del catálogo. Peso en kg; si no se registró, null. Nunca envíes identificadores del origen ni datos de otras personas.",
  inputSchema: { type: "object", additionalProperties: false, required: ["fecha","ejercicios"], properties: {
    fecha: {type:"string",format:"date"}, duracion_minutos:{type:["integer","null"],minimum:1,maximum:600}, ejercicios:{type:"array",minItems:1,maxItems:30,items:item},
  } },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};
function entero(x:unknown,min:number,max:number): x is number { return typeof x==="number" && Number.isInteger(x) && x>=min && x<=max; }
export function validarImportacion(raw: unknown) {
  const {fecha, duracion_minutos = null, ejercicios} = obj(raw, ["fecha","duracion_minutos","ejercicios"]);
  if (typeof fecha !== "string" || !isIsoDate(fecha) || fecha < "2000-01-01") return fail("Fecha YYYY-MM-DD no válida.");
  if (duracion_minutos !== null && !entero(duracion_minutos,1,600)) return fail("Duración inválida.");
  if (!Array.isArray(ejercicios) || !ejercicios.length || ejercicios.length > 30) return fail("Entre 1 y 30 ejercicios.");
  let total=0;
  const normalizados=ejercicios.map(e=>{
    const {nombre,series}=obj(e,["nombre","series"]);
    if (typeof nombre !== "string" || !nombre.trim() || nombre.trim().length>100) return fail("Nombre de ejercicio inválido.");
    if (!Array.isArray(series) || !series.length || series.length>20) return fail("Entre 1 y 20 series por ejercicio.");
    total+=series.length;
    return {nombre:nombre.trim(),series:series.map(s=>{
      const {repeticiones,peso=null}=obj(s,["repeticiones","peso"]);
      if (!entero(repeticiones,1,500)) return fail("Repeticiones inválidas.");
      if (peso!==null && (typeof peso!=="number" || !Number.isFinite(peso) || peso<0 || peso>1000)) return fail("Peso inválido.");
      return {repeticiones,peso};
    })};
  });
  if (total>150) return fail("Máximo 150 series por sesión.");
  return {fecha,duracion_minutos,ejercicios:normalizados};
}
