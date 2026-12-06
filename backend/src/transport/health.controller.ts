import { Controller, Get, Inject } from '@nestjs/common';
import type { JunctionRepository } from '../domain';
import { JUNCTION_REPO } from '../app/tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(JUNCTION_REPO) private readonly junctions: JunctionRepository) {}

  @Get()
  health() {
    return { status: 'ok', junctions: this.junctions.findAll().length };
  }
}