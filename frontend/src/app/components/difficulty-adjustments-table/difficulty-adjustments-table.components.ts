import { Component, Inject, LOCALE_ID, OnInit } from '@angular/core';
import { combineLatest, Observable } from 'rxjs';
import { map, startWith } from 'rxjs/operators';
import { ApiService } from '@app/services/api.service';
import { formatNumber } from '@angular/common';
import { AmountShortenerPipe } from '@app/shared/pipes/amount-shortener.pipe';
import { StateService } from '@app/services/state.service';

@Component({
  selector: 'app-difficulty-adjustments-table',
  templateUrl: './difficulty-adjustments-table.component.html',
  styleUrls: ['./difficulty-adjustments-table.component.scss'],
  styles: [`
    .loadingGraphs {
      position: absolute;
      top: 50%;
      left: calc(50% - 15px);
      z-index: 99;
    }
  `],
  standalone: false,
})
export class DifficultyAdjustmentsTable implements OnInit {
  hashrateObservable$: Observable<any>;
  isLoading = true;
  asertNote = false;
  formatNumber = formatNumber;

  constructor(
    @Inject(LOCALE_ID) public locale: string,
    private apiService: ApiService,
    public amountShortenerPipe: AmountShortenerPipe,
    public stateService: StateService
  ) {
  }

  ngOnInit(): void {
    let decimals = 2;
    if (this.stateService.network === 'signet') {
      decimals = 5;
    }

    // eCash Explorer: from ASERT's first block (the difficulty moves every block) the rows are one every 144 blocks,
    // each with the change over those blocks; the first is ASERT's start
    this.hashrateObservable$ = combineLatest([
      this.apiService.getDifficultyAdjustments$('3m'),
      this.stateService.difficultyAdjustment$.pipe(map(da => da?.asert?.activationHeight ?? null), startWith(null as number | null)),
    ])
      .pipe(
        map(([response, asertHeight]) => {
          const data = response.body;
          const tableData = [];
          for (const adjustment of data) {
            const height = adjustment[1];
            tableData.push({
              height,
              timestamp: adjustment[0],
              change: (adjustment[3] - 1) * 100,
              difficultyShorten: this.amountShortenerPipe.transform(adjustment[2], decimals),
              asert: asertHeight !== null && height >= asertHeight ? (height === asertHeight ? 'start' : '144') : null,
            });
          }
          this.isLoading = false;
          this.asertNote = tableData.slice(0, 6).some(r => r.asert);
          return tableData.slice(0, 6);
        }),
      );
  }

  isMobile() {
    return (window.innerWidth <= 767.98);
  }
}
