import { productionHandler } from './production.ts';

Deno.serve(productionHandler(name => Deno.env.get(name)));
