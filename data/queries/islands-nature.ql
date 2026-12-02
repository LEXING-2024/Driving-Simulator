[out:json][timeout:180];
(
  way["place"~"island|islet"](22.98,112.39,23.33,112.80);
  relation["place"~"island|islet"](22.98,112.39,23.33,112.80);
  way["natural"~"wood|scrub|heath|grassland|bare_rock|scree|sand|beach"](22.98,112.39,23.33,112.80);
  relation["natural"~"wood|scrub|heath|grassland|bare_rock|scree|sand|beach"](22.98,112.39,23.33,112.80);
);
out geom;
