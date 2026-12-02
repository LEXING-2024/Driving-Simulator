[out:json][timeout:180];
(
  way["railway"~"rail|light_rail|subway|tram"](22.98,112.39,23.33,112.80);
  way["waterway"](22.98,112.39,23.33,112.80);
  way["natural"="water"](22.98,112.39,23.33,112.80);
  relation["natural"="water"](22.98,112.39,23.33,112.80);
  way["landuse"~"reservoir|basin|forest|grass|meadow|farmland|residential|commercial|industrial|retail|park|cemetery|school|university|orchard"](22.98,112.39,23.33,112.80);
  way["leisure"~"park|garden|pitch|golf_course|nature_reserve"](22.98,112.39,23.33,112.80);
  way["man_made"~"bridge|pier"](22.98,112.39,23.33,112.80);
);
out geom;
