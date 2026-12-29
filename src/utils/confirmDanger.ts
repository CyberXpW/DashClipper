import { message } from "@tauri-apps/plugin-dialog";

/**
 * Confirmação para ações que apagam algo. "Cancelar" ocupa o lugar do botão padrão:
 * um Enter distraído não confirma, e fechar a caixa também cancela.
 * (window.confirm não serve: no Tauri ele devolve uma Promise, que sempre conta como "sim".)
 */
export async function confirmDanger(title: string, text: string, action: string): Promise<boolean> {
  const answer = await message(text, { title, kind: "warning", buttons: { ok: "Cancelar", cancel: action } });
  return answer === action;
}
