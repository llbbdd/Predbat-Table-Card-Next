import { z } from 'zod';

const WeatherConditionSchema = z.enum([
  'cloudy',
  'partlycloudy',
  'clear-night',
  'sunny',
  'rainy',
  'snowy',
  'windy',
  'fog',
  'exceptional',
  'hail',
  'lightning',
  'lightning-rainy',
  'pouring',
  'snowy-rainy',
  'windy-variant'
]);

const WeatherForecastItemSchema = z.object({
  condition: WeatherConditionSchema,
  datetime: z.string().transform((str) => {
    const date = new Date(str);

    if (Number.isNaN(date.getTime())) throw new Error(`Invalid forecast datetime: ${str}`);

    const pad = (value: number): string => String(value).padStart(2, '0');

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }),
  //wind_bearing: z.number(),
  //cloud_coverage: z.number(),
  //uv_index: z.number(),
  temperature: z.number(),
  //wind_speed: z.number(),
  precipitation: z.number().optional(),
  precipitation_probability: z.number().nullable().optional()
  //humidity: z.number()
});

export const WeatherForecastArraySchema = z.array(WeatherForecastItemSchema);

export type WeatherForecastArray = z.infer<typeof WeatherForecastArraySchema>;

export type WeatherForecastParseResult = {
  forecast: WeatherForecastArray;
  rejectedItems: number;
};

export const parseWeatherForecastItems = (items: unknown[]): WeatherForecastParseResult => {
  const forecast: WeatherForecastArray = [];
  let rejectedItems = 0;

  for (const item of items) {
    try {
      const result = WeatherForecastItemSchema.safeParse(item);

      if (result.success) forecast.push(result.data);
      else rejectedItems++;
    }
    catch {
      // Zod safeParse does not catch a throwing transform, e.g. an invalid datetime.
      rejectedItems++;
    }
  }

  return { forecast, rejectedItems };
};

export const WeatherAttributesSchema = z.object({
  friendly_name: z.string(),
  temperature_unit: z.enum(['°C', '°F'])
});