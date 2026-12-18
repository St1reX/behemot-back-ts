import { z } from 'zod';

export const decimalSchema = z.number().nonnegative().max(9999.99).multipleOf(0.01);
export const dimensionSchema = decimalSchema.positive();
export const weightSchema = z.number().positive().max(9999.999).multipleOf(0.001);
