export const calculateProfitPercentage = (
  profit: number,
  totalCost: number,
): number => {
  const cost = Number(totalCost);
  // Sin base de costo no hay porcentaje calculable. Usamos el mismo valor que inventario.
  if (!cost) return 0;
  return +((Number(profit) / cost) * 100).toFixed(3);
};
