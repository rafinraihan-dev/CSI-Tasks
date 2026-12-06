import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { JunctionService } from '../app/junction.service';

@Controller('telemetry')
export class TelemetryController {
  constructor(private readonly service: JunctionService) {}

  @Post('events')
  @HttpCode(200)
  ingest(@Body() body: unknown) {
    return this.service.ingestTelemetry(body);
  }
}