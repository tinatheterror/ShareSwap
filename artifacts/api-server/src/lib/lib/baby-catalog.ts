/** The countries a list price can be recorded for. A product's price in a country is in that country's own currency. */
/** The currency of the Canadian list prices below. */
const CAD = "CAD";

export type CatalogCountry = "CA" | "US";
export type CatalogPrice = { price: number; currency: string };

export interface CatalogProduct {
  brand: string;
  model: string;
  category: "Stroller" | "Car Seat" | "High Chair";
  /** List price (MSRP) per country, looked up in that country (never converted from another). A country with no entry is not checked. */
  msrp: Partial<Record<CatalogCountry, CatalogPrice>>;
  aliases: string[];
}

interface CatalogBrand {
  name: string;
  aliases: string[];
  products: Omit<CatalogProduct, "brand">[];
}

const CATALOG: CatalogBrand[] = [
  // ─── STROLLERS ────────────────────────────────────────────────────────────
  {
    name: "UPPAbaby", aliases: ["uppababy", "uppa baby"],
    products: [
      { model: "Vista V2",     aliases: ["vista v2","vista v3","vista"],       category: "Stroller", msrp: {} },
      { model: "Cruz V2",      aliases: ["cruz v2","cruz"],                    category: "Stroller", msrp: {} },
      { model: "Ridge",        aliases: ["ridge"],                             category: "Stroller", msrp: { CA: { price: 949.99, currency: CAD } } },
      { model: "Minu V2",      aliases: ["minu v2","minu v3","minu"],          category: "Stroller", msrp: {} },
      { model: "Alta",         aliases: ["alta"],                              category: "Stroller", msrp: {} },
      { model: "G-Luxe",       aliases: ["g-luxe","gluxe","g luxe"],           category: "Stroller", msrp: { CA: { price: 399.99, currency: CAD } } },
      { model: "G-Link 2",     aliases: ["g-link 2","glink","g link"],         category: "Stroller", msrp: { CA: { price: 749.99, currency: CAD } } },
    ],
  },
  {
    name: "Nuna", aliases: ["nuna"],
    products: [
      { model: "Mixx Next",    aliases: ["mixx next","mixx"],                  category: "Stroller", msrp: { CA: { price: 1200, currency: CAD } } },
      { model: "Triv Next",    aliases: ["triv next","triv"],                  category: "Stroller", msrp: { CA: { price: 1100, currency: CAD } } },
      { model: "Demi Grow",    aliases: ["demi grow","demi next","demi"],      category: "Stroller", msrp: {} },
      { model: "TAVO Next",    aliases: ["tavo next","tavo"],                  category: "Stroller", msrp: {} },
      { model: "Ixxa",         aliases: ["ixxa"],                              category: "Stroller", msrp: {} },
      { model: "PIPA rx",      aliases: ["pipa rx","pipa rx2","pipa"],         category: "Car Seat", msrp: {} },
      { model: "PIPA lite rx", aliases: ["pipa lite rx","pipa lite"],          category: "Car Seat", msrp: {} },
      { model: "RAVA",         aliases: ["rava"],                              category: "Car Seat", msrp: { CA: { price: 810, currency: CAD } } },
      { model: "REBL Plus",    aliases: ["rebl plus","rebl"],                  category: "Car Seat", msrp: {} },
      { model: "EXEC",         aliases: ["exec"],                              category: "Car Seat", msrp: {} },
    ],
  },
  {
    name: "Bugaboo", aliases: ["bugaboo"],
    products: [
      { model: "Fox 5",        aliases: ["fox 5","fox 4","fox 3","fox"],       category: "Stroller", msrp: { CA: { price: 1599, currency: CAD } } },
      { model: "Cameleon 3",   aliases: ["cameleon 3","cameleon"],             category: "Stroller", msrp: {} },
      { model: "Bee 6",        aliases: ["bee 6","bee 5","bee"],               category: "Stroller", msrp: {} },
      { model: "Butterfly",    aliases: ["butterfly"],                         category: "Stroller", msrp: { CA: { price: 679, currency: CAD } } },
      { model: "Ant",          aliases: ["ant"],                               category: "Stroller", msrp: {} },
      { model: "Donkey 5",     aliases: ["donkey 5","donkey 3","donkey"],      category: "Stroller", msrp: {} },
    ],
  },
  {
    name: "Baby Jogger", aliases: ["baby jogger","babyjogger"],
    products: [
      { model: "City Mini GT2", aliases: ["city mini gt2","city mini gt","city mini"], category: "Stroller", msrp: { CA: { price: 679.99, currency: CAD } } },
      { model: "City Mini 2",   aliases: ["city mini 2"],                             category: "Stroller", msrp: {} },
      { model: "City Select 2", aliases: ["city select 2","city select lux","city select"], category: "Stroller", msrp: { CA: { price: 859.99, currency: CAD } } },
      { model: "City Tour Lux", aliases: ["city tour lux","city tour lux 2","city tour"], category: "Stroller", msrp: {} },
      { model: "Summit X3",     aliases: ["summit x3","summit"],                      category: "Stroller", msrp: { CA: { price: 799.99, currency: CAD } } },
    ],
  },
  {
    name: "Graco", aliases: ["graco"],
    products: [
      { model: "Modes Nest",    aliases: ["modes nest","modes nest2"],          category: "Stroller", msrp: {} },
      { model: "Modes Element", aliases: ["modes element"],                    category: "Stroller", msrp: {} },
      { model: "UNO2DUO",       aliases: ["uno2duo","uno 2 duo"],              category: "Stroller", msrp: {} },
      { model: "Extend2Fit",    aliases: ["extend2fit","extend 2 fit"],        category: "Car Seat", msrp: { CA: { price: 419.99, currency: CAD } } },
      { model: "SlimFit3 LX",   aliases: ["slimfit3","slimfit 3","slim fit 3"], category: "Car Seat", msrp: { CA: { price: 499.99, currency: CAD } } },
      { model: "SnugRide 35",   aliases: ["snugride 35","snugride"],           category: "Car Seat", msrp: { CA: { price: 389.99, currency: CAD } } },
      { model: "Nautilus 65",   aliases: ["nautilus 65","nautilus"],           category: "Car Seat", msrp: {} },
    ],
  },
  {
    name: "Britax", aliases: ["britax","britax römer","britax romer"],
    products: [
      { model: "B-Lively",   aliases: ["b-lively","b lively","blively"],       category: "Stroller", msrp: {} },
      { model: "B-Free",     aliases: ["b-free","b free","bfree"],             category: "Stroller", msrp: {} },
      { model: "B-Agile",    aliases: ["b-agile","b agile","bagile"],          category: "Stroller", msrp: {} },
      { model: "Advocate",   aliases: ["advocate"],                            category: "Car Seat", msrp: {} },
      { model: "Marathon",   aliases: ["marathon"],                            category: "Car Seat", msrp: {} },
      { model: "Boulevard",  aliases: ["boulevard"],                           category: "Car Seat", msrp: {} },
      { model: "One4Life",   aliases: ["one4life","one 4 life"],               category: "Car Seat", msrp: { CA: { price: 689.99, currency: CAD } } },
      { model: "B-Safe 35",  aliases: ["b-safe 35","bsafe 35","b safe 35","b safe gen2","bsafe"], category: "Car Seat", msrp: {} },
    ],
  },
  {
    name: "Cybex", aliases: ["cybex"],
    products: [
      { model: "Balios S Lux", aliases: ["balios s lux","balios s","balios"],  category: "Stroller", msrp: { CA: { price: 1099.95, currency: CAD } } },
      { model: "Priam 4",      aliases: ["priam 4","priam 3","priam"],         category: "Stroller", msrp: { CA: { price: 1599.99, currency: CAD } } },
      { model: "Gazelle S",    aliases: ["gazelle s","gazelle"],               category: "Stroller", msrp: { CA: { price: 1299.95, currency: CAD } } },
      { model: "Eezy S Twist", aliases: ["eezy s twist","eezy s+","eezy s plus","eezy twist","eezy"], category: "Stroller", msrp: {} },
      { model: "Mios",         aliases: ["mios"],                              category: "Stroller", msrp: { CA: { price: 1149.95, currency: CAD } } },
      { model: "Cloud G",      aliases: ["cloud g","cloud g lux","cloud t"],   category: "Car Seat", msrp: { CA: { price: 699.95, currency: CAD } } },
    ],
  },
  {
    name: "Thule", aliases: ["thule"],
    products: [
      { model: "Spring",        aliases: ["spring"],                           category: "Stroller", msrp: { CA: { price: 529.95, currency: CAD } } },
      { model: "Sleek",         aliases: ["sleek"],                            category: "Stroller", msrp: {} },
      { model: "Urban Glide 3", aliases: ["urban glide 3","urban glide 2","urban glide"], category: "Stroller", msrp: { CA: { price: 899.95, currency: CAD } } },
    ],
  },
  // ─── CAR SEATS ────────────────────────────────────────────────────────────
  {
    name: "Clek", aliases: ["clek"],
    products: [
      { model: "Fllo",     aliases: ["fllo"],                                  category: "Car Seat", msrp: { CA: { price: 529.99, currency: CAD } } },
      { model: "Foonf",    aliases: ["foonf"],                                 category: "Car Seat", msrp: { CA: { price: 774.99, currency: CAD } } },
      { model: "Liing",    aliases: ["liing"],                                 category: "Car Seat", msrp: { CA: { price: 649.99, currency: CAD } } },
      { model: "Oobr",     aliases: ["oobr","oobr max"],                       category: "Car Seat", msrp: { CA: { price: 469.99, currency: CAD } } },
    ],
  },
  {
    name: "Chicco", aliases: ["chicco"],
    products: [
      { model: "NextFit Max", aliases: ["nextfit max","nextfit","next fit max"], category: "Car Seat", msrp: {} },
      { model: "KeyFit 35",   aliases: ["keyfit 35","key fit 35"],             category: "Car Seat", msrp: { CA: { price: 449.99, currency: CAD } } },
      { model: "KeyFit 30",   aliases: ["keyfit 30","key fit 30","keyfit"],    category: "Car Seat", msrp: { CA: { price: 399.99, currency: CAD } } },
      { model: "Fit4",        aliases: ["fit4","fit 4"],                       category: "Car Seat", msrp: {} },
      { model: "MyFit Harness", aliases: ["myfit harness","myfit","my fit"],   category: "Car Seat", msrp: {} },
    ],
  },
  // ─── HIGH CHAIRS ──────────────────────────────────────────────────────────
  {
    name: "Stokke", aliases: ["stokke"],
    products: [
      { model: "Tripp Trapp", aliases: ["tripp trapp","trip trap","triptrapp"], category: "High Chair", msrp: {} },
      { model: "Steps",       aliases: ["steps baby set","steps"],             category: "High Chair", msrp: { CA: { price: 344.99, currency: CAD } } },
      { model: "Clikk",       aliases: ["clikk","click"],                      category: "High Chair", msrp: { CA: { price: 278.99, currency: CAD } } },
      { model: "Nomi",        aliases: ["nomi"],                               category: "High Chair", msrp: { CA: { price: 354.99, currency: CAD } } },
    ],
  },
  {
    name: "Peg Perego", aliases: ["peg perego","pegperego"],
    products: [
      { model: "Tatamia",            aliases: ["tatamia"],                     category: "High Chair", msrp: { CA: { price: 569.99, currency: CAD } } },
      { model: "Prima Pappa Zero3",  aliases: ["prima pappa zero3","prima pappa zero 3","prima pappa"], category: "High Chair", msrp: { CA: { price: 349.99, currency: CAD } } },
      { model: "Prima Pappa Follow Me", aliases: ["prima pappa follow me","follow me"], category: "High Chair", msrp: {} },
      { model: "Siesta",             aliases: ["siesta"],                      category: "High Chair", msrp: { CA: { price: 379.99, currency: CAD } } },
    ],
  },
  {
    name: "Maxi-Cosi", aliases: ["maxi-cosi","maxi cosi","maxicosi"],
    products: [
      { model: "Moa 8-in-1",  aliases: ["moa 8-in-1","moa 8 in 1","moa"],    category: "High Chair", msrp: { CA: { price: 299.99, currency: CAD } } },
      { model: "Minla 6-in-1", aliases: ["minla 6-in-1","minla 6 in 1","minla"], category: "High Chair", msrp: { CA: { price: 369.99, currency: CAD } } },
    ],
  },
  {
    name: "Abiie", aliases: ["abiie"],
    products: [
      { model: "Beyond Junior Y", aliases: ["beyond junior y","beyond junior","beyond"], category: "High Chair", msrp: {} },
    ],
  },
  {
    name: "IKEA", aliases: ["ikea"],
    products: [
      { model: "Antilop", aliases: ["antilop"],                               category: "High Chair", msrp: { CA: { price: 29.99, currency: CAD } } },
      { model: "Langur",  aliases: ["langur"],                                category: "High Chair", msrp: {} },
      { model: "Blåmes",  aliases: ["blames","blåmes"],                       category: "High Chair", msrp: { CA: { price: 89, currency: CAD } } },
    ],
  },
];

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function scoreMatch(a: string, b: string): number {
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return 1.0;
  if (na.includes(nb) || nb.includes(na)) return 0.85;
  const aWords = na.split(" ");
  const bWords = nb.split(" ");
  const overlap = bWords.filter((w) => w.length > 2 && aWords.includes(w)).length;
  if (overlap > 0) return 0.55 + 0.2 * (overlap / Math.max(aWords.length, bWords.length));
  return 0;
}

export interface CatalogMatch {
  brand: string;
  model: string;
  category: string;
  /** The product's list price in the requested country, or null when the catalog has none for it. */
  msrp: number | null;
  currency: string | null;
  confidence: number;
  displayName: string;
  brandOnly: boolean;
}

export function matchCatalog(aiBrand: string, aiModel: string, country: CatalogCountry = "CA"): CatalogMatch | null {
  if (!aiBrand || aiBrand.toLowerCase() === "unknown") return null;

  let bestBrand: CatalogBrand | null = null;
  let bestBrandScore = 0;

  for (const entry of CATALOG) {
    const nameScore = scoreMatch(aiBrand, entry.name);
    const aliasScore = Math.max(...entry.aliases.map((a) => scoreMatch(aiBrand, a)));
    const score = Math.max(nameScore, aliasScore);
    if (score > bestBrandScore) {
      bestBrandScore = score;
      bestBrand = entry;
    }
  }

  if (!bestBrand || bestBrandScore < 0.7) return null;

  if (!aiModel || aiModel.trim() === "") {
    return {
      brand: bestBrand.name,
      model: "",
      category: bestBrand.products[0]?.category ?? "Baby & Kids",
      msrp: null,
      currency: null,
      confidence: bestBrandScore * 0.6,
      displayName: bestBrand.name,
      brandOnly: true,
    };
  }

  let bestProduct: (typeof bestBrand.products)[0] | null = null;
  let bestModelScore = 0;

  for (const product of bestBrand.products) {
    const nameScore = scoreMatch(aiModel, product.model);
    const aliasScore = Math.max(...product.aliases.map((a) => scoreMatch(aiModel, a)));
    const score = Math.max(nameScore, aliasScore);
    if (score > bestModelScore) {
      bestModelScore = score;
      bestProduct = product;
    }
  }

  if (!bestProduct || bestModelScore < 0.5) {
    return {
      brand: bestBrand.name,
      model: "",
      category: bestBrand.products[0]?.category ?? "Baby & Kids",
      msrp: null,
      currency: null,
      confidence: bestBrandScore * 0.6,
      displayName: bestBrand.name,
      brandOnly: true,
    };
  }

  const combined = bestBrandScore * 0.5 + bestModelScore * 0.5;
  return {
    brand: bestBrand.name,
    model: bestProduct.model,
    category: bestProduct.category,
    msrp: bestProduct.msrp[country]?.price ?? null,
    currency: bestProduct.msrp[country]?.currency ?? null,
    confidence: Math.min(0.98, combined),
    displayName: `${bestBrand.name} ${bestProduct.model} ${bestProduct.category}`,
    brandOnly: false,
  };
}
