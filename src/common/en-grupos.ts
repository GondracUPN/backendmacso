/** Ejecuta lecturas independientes a la vez, sin acaparar el pool de conexiones. Conserva el orden. */
export async function enGrupos<T extends readonly (() => Promise<any>)[]>(
  tareas: readonly [...T], maximo = 4,
): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const resultados: any[] = new Array(tareas.length);
  let siguiente = 0;
  let fallo = false;
  await Promise.all(Array.from({ length: Math.min(maximo, tareas.length) }, async () => {
    while (!fallo && siguiente < tareas.length) {
      const indice = siguiente++;
      try { resultados[indice] = await tareas[indice](); } catch (error) { fallo = true; throw error; }
    }
  }));
  return resultados as any;
}
