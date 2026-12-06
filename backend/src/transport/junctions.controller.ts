import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { JunctionService } from '../app/junction.service';

@Controller('junctions')
export class JunctionsController {
  constructor(private readonly service: JunctionService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.service.createJunction(body);
  }

  @Get()
  list() {
    return this.service.list();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Get(':id/history')
  history(
    @Param('id') id: string,
    @Query() query: { event_type?: string; direction?: string; mode?: string; limit?: string },
  ) {
    return this.service.history(id, query);
  }
}