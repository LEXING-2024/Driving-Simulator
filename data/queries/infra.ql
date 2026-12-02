[out:json][timeout:300][maxsize:1073741824];
(
  way["highway"](22.98,112.40,23.26,112.67);
  way["railway"~"rail|light_rail|subway|tram|narrow_gauge"](22.98,112.40,23.26,112.67);
  way["waterway"](22.98,112.40,23.26,112.67);
  way["natural"="water"](22.98,112.40,23.26,112.67);
  way["landuse"~"reservoir|basin|forest|grass|meadow|farmland|residential|commercial|industrial|retail|park|cemetery|school|university|orchard"](22.98,112.40,23.26,112.67);
  way["leisure"~"park|garden|pitch|golf_course|nature_reserve"](22.98,112.40,23.26,112.67);
  way["man_made"~"bridge|pier|embankment"](22.98,112.40,23.26,112.67);
  node["highway"~"traffic_signals|stop|give_way|crossing"](22.98,112.40,23.26,112.67);
);
out body;
>;
out skel qt;
